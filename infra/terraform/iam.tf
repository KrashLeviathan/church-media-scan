# ---------------------------------------------------------------------------------------------
# Runtime identity of the `lookup` function. It only makes outbound HTTPS calls to public
# catalogs, so it gets no roles at all. functions/src/index.ts selects it with
# serviceAccount: "lookup-fn@".
# ---------------------------------------------------------------------------------------------
resource "google_service_account" "lookup_runtime" {
  project      = var.project_id
  account_id   = "lookup-fn"
  display_name = "Cloud Function: lookup (runtime)"
  depends_on   = [time_sleep.after_services]
}

# Cloud Functions (2nd gen) builds run as the default compute service account.
resource "google_project_iam_member" "compute_sa_builder" {
  project    = var.project_id
  role       = "roles/cloudbuild.builds.builder"
  member     = "serviceAccount:${local.compute_sa}"
  depends_on = [time_sleep.after_services]
}

# Event-triggered functions (`scanWorker`, on new Firestore documents): `firebase deploy` checks
# that these bindings exist and tries to add any that are missing, which the deployer may not do.
# Pub/Sub's service agent makes the tokens that push events (only needed by projects made before
# April 2021), and the default compute account must be able to receive events and invoke.
resource "google_project_iam_member" "pubsub_agent_token_creator" {
  project    = var.project_id
  role       = "roles/iam.serviceAccountTokenCreator"
  member     = "serviceAccount:service-${data.google_project.this.number}@gcp-sa-pubsub.iam.gserviceaccount.com"
  depends_on = [time_sleep.after_services]
}

resource "google_project_iam_member" "compute_sa_events" {
  for_each = toset(["roles/eventarc.eventReceiver", "roles/run.invoker"])

  project    = var.project_id
  role       = each.value
  member     = "serviceAccount:${local.compute_sa}"
  depends_on = [time_sleep.after_services]
}

# ---------------------------------------------------------------------------------------------
# GitHub Actions deployer: keyless auth through Workload Identity Federation.
# ---------------------------------------------------------------------------------------------
resource "google_service_account" "deployer" {
  project      = var.project_id
  account_id   = "github-deployer"
  display_name = "GitHub Actions deployer"
  depends_on   = [time_sleep.after_services]
}

locals {
  # artifactregistry.admin:  `firebase deploy --force` sets the function image cleanup policy
  # cloudfunctions.admin:    deploy the function
  # eventarc.developer:      create and update scanWorker's Firestore trigger
  # firebase.viewer:         read the Firebase project
  # firebasehosting.admin:   upload and release Hosting versions
  # run.admin:               make the 2nd-gen function publicly invokable
  # serviceUsageConsumer:    call APIs billed to the project
  # serviceUsageViewer:      check which APIs are enabled
  deployer_roles = [
    "roles/artifactregistry.admin",
    "roles/cloudfunctions.admin",
    "roles/eventarc.developer",
    "roles/firebase.viewer",
    "roles/firebasehosting.admin",
    "roles/run.admin",
    "roles/serviceusage.serviceUsageConsumer",
    "roles/serviceusage.serviceUsageViewer",
  ]
}

resource "google_project_iam_member" "deployer" {
  for_each = toset(local.deployer_roles)

  project = var.project_id
  role    = each.value
  member  = "serviceAccount:${google_service_account.deployer.email}"
}

# The deployer may act as the function's runtime and build identities, and nothing else.
resource "google_service_account_iam_member" "deployer_acts_as_runtime" {
  service_account_id = google_service_account.lookup_runtime.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.deployer.email}"
}

resource "google_service_account_iam_member" "deployer_acts_as_compute" {
  service_account_id = "projects/${var.project_id}/serviceAccounts/${local.compute_sa}"
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.deployer.email}"
  depends_on         = [time_sleep.after_services]
}

# `firebase deploy` refuses to deploy functions unless the caller can act as the App Engine
# default service account, even though 2nd-gen functions never use it (checkServiceAccountIam in
# firebase-tools). Firebase creates this account when it is added to the project.
resource "google_service_account_iam_member" "deployer_acts_as_appspot" {
  service_account_id = "projects/${var.project_id}/serviceAccounts/${var.project_id}@appspot.gserviceaccount.com"
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.deployer.email}"
  depends_on         = [google_firebase_project.this]
}

resource "google_iam_workload_identity_pool" "github" {
  project                   = var.project_id
  workload_identity_pool_id = "github"
  display_name              = "GitHub Actions"
  depends_on                = [time_sleep.after_services]
}

resource "google_iam_workload_identity_pool_provider" "github" {
  project                            = var.project_id
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "github-oidc"
  display_name                       = "GitHub OIDC"

  attribute_mapping = {
    "google.subject"        = "assertion.sub"
    "attribute.repository"  = "assertion.repository"
    "attribute.environment" = "assertion.environment"
    "attribute.ref"         = "assertion.ref"
  }

  # Only jobs in this repository that run in the protected deploy environment get tokens. The
  # numeric IDs pin the repository and its owner for good: a name can be registered again by
  # someone else if the account or repository is ever renamed or deleted, an ID can't.
  attribute_condition = join(" && ", [
    "assertion.repository == \"${var.github_repository}\"",
    "assertion.repository_id == \"${var.github_repository_id}\"",
    "assertion.repository_owner_id == \"${var.github_repository_owner_id}\"",
    "assertion.environment == \"${var.github_environment}\"",
  ])

  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

resource "google_service_account_iam_member" "github_impersonates_deployer" {
  service_account_id = google_service_account.deployer.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.repository/${var.github_repository}"
}
