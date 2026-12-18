# ---------------------------------------------------------------------------------------------
# Sign-in and the included AI: the Firebase web app config that Google sign-in reads, the
# Firestore database that keeps members, usage and saved guides (with their 30-day TTL), the AI key's secret, and the runtime identity
# of the `api` and `ai` functions. Google sign-in itself is switched on in the Firebase console
# (docs/DEPLOYMENT.md, "Accounts and the included AI").
# ---------------------------------------------------------------------------------------------

# Hosting serves this app's config at /__/firebase/init.json, which the web app loads at sign-in.
resource "google_firebase_web_app" "default" {
  provider     = google-beta
  project      = var.project_id
  display_name = "Media Scan"

  # Keep the app (and its API key) if this config is ever removed.
  deletion_policy = "ABANDON"

  depends_on = [google_firebase_project.this]
}

resource "google_firestore_database" "default" {
  project     = var.project_id
  name        = "(default)"
  location_id = var.region
  type        = "FIRESTORE_NATIVE"

  # Members and usage history live here: never delete them by accident.
  delete_protection_state = "DELETE_PROTECTION_ENABLED"
  deletion_policy         = "ABANDON"

  depends_on = [time_sleep.after_services]
}

# Saved guides (functions/src/guides.ts), the shared guides in people's histories, and the daily
# counters expire: Firestore's TTL
# policy deletes each document once its expiresAt has passed (usually within a day), so a guide is
# gone about 30 days after it was saved. The functions refuse expired guides before then.
# Nothing queries these fields, so they aren't indexed either: a timestamp index on a field that
# always grows creates write hotspots, and the guide itself (payload) is large, opaque text.
resource "google_firestore_field" "guides_ttl" {
  project    = var.project_id
  database   = google_firestore_database.default.name
  collection = "guides"
  field      = "expiresAt"

  ttl_config {}
  index_config {}
}

resource "google_firestore_field" "guides_payload_unindexed" {
  project    = var.project_id
  database   = google_firestore_database.default.name
  collection = "guides"
  field      = "payload"

  index_config {}
}

# Shared guides in someone's history: they expire with the guide they point to.
resource "google_firestore_field" "guide_refs_ttl" {
  project    = var.project_id
  database   = google_firestore_database.default.name
  collection = "guideRefs"
  field      = "expiresAt"

  ttl_config {}
  index_config {}
}

resource "google_firestore_field" "quotas_ttl" {
  project    = var.project_id
  database   = google_firestore_database.default.name
  collection = "quotas"
  field      = "expiresAt"

  ttl_config {}
  index_config {}
}

# Background scans (functions/src/scans.ts): a finished one lasts as long as its guide, a failed one
# 7 days, a cancelled one a day. Looked up by owner and by guideId, so its automatic indexes stay.
resource "google_firestore_field" "scans_ttl" {
  project    = var.project_id
  database   = google_firestore_database.default.name
  collection = "scans"
  field      = "expiresAt"

  ttl_config {}
  index_config {}
}

# Feedback on guides (functions/src/guides.ts) is kept 180 days. Unlike the others, the admin page
# lists it by updatedAt, which keeps its automatic index; expiresAt is only for the TTL policy.
resource "google_firestore_field" "feedback_ttl" {
  project    = var.project_id
  database   = google_firestore_database.default.name
  collection = "feedback"
  field      = "expiresAt"

  ttl_config {}
  index_config {}
}

# Only the functions (through the Admin SDK, which ignores rules) read or write Firestore.
resource "google_firebaserules_ruleset" "firestore" {
  provider = google-beta
  project  = var.project_id

  source {
    files {
      name    = "firestore.rules"
      content = file("${path.module}/../../firestore.rules")
    }
  }

  lifecycle {
    create_before_destroy = true
  }

  depends_on = [google_firestore_database.default]
}

resource "google_firebaserules_release" "firestore" {
  provider     = google-beta
  project      = var.project_id
  name         = "cloud.firestore"
  ruleset_name = google_firebaserules_ruleset.firestore.name

  lifecycle {
    replace_triggered_by = [google_firebaserules_ruleset.firestore]
  }
}

# The AI provider key for signed-in people with access. Terraform only creates the secret with a
# "not-set" placeholder (the functions treat it as "no key"), so deploys work before there is a
# real key; add the real key as a new version outside Terraform (docs/DEPLOYMENT.md). Its value
# never passes through Terraform state.
resource "google_secret_manager_secret" "managed_ai_key" {
  project   = var.project_id
  secret_id = "MANAGED_AI_API_KEY"

  replication {
    auto {}
  }

  depends_on = [time_sleep.after_services]
}

resource "google_secret_manager_secret_version" "managed_ai_key_placeholder" {
  secret      = google_secret_manager_secret.managed_ai_key.id
  secret_data = "not-set"

  # Later versions (the real key) are added outside Terraform; leave this one alone.
  deletion_policy = "ABANDON"
  lifecycle {
    ignore_changes = [enabled, secret_data]
  }
}

# Runtime identity of `ai`, the included-AI proxy (functions/src/index.ts): reads and writes
# Firestore and reads the AI key, nothing else. (Named app-fn because `api` used to share it.)
resource "google_service_account" "app_runtime" {
  project      = var.project_id
  account_id   = "app-fn"
  display_name = "Cloud Function: ai (runtime)"
  depends_on   = [time_sleep.after_services]
}

resource "google_project_iam_member" "app_runtime_firestore" {
  project = var.project_id
  role    = "roles/datastore.user"
  member  = "serviceAccount:${google_service_account.app_runtime.email}"
}

resource "google_secret_manager_secret_iam_member" "app_runtime_reads_key" {
  project   = var.project_id
  secret_id = google_secret_manager_secret.managed_ai_key.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.app_runtime.email}"
}

# `scanWorker` runs as app-fn too, started by an Eventarc trigger on new scans/{id} documents, which
# calls it as app-fn: that identity receives the events and invokes the function.
resource "google_project_iam_member" "app_runtime_event_receiver" {
  for_each = toset(["roles/eventarc.eventReceiver", "roles/run.invoker"])

  project = var.project_id
  role    = each.value
  member  = "serviceAccount:${google_service_account.app_runtime.email}"
}

resource "google_service_account_iam_member" "deployer_acts_as_app_runtime" {
  service_account_id = google_service_account.app_runtime.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.deployer.email}"
}

# Runtime identity of `api` (sign-in, saved guides, admin): Firestore only. It handles the most
# varied public input, so it gets no access to the AI key; it learns whether the included AI is on
# from the MANAGED_AI_ENABLED setting instead.
resource "google_service_account" "api_runtime" {
  project      = var.project_id
  account_id   = "api-fn"
  display_name = "Cloud Function: api (runtime)"
  depends_on   = [time_sleep.after_services]
}

resource "google_project_iam_member" "api_runtime_firestore" {
  project = var.project_id
  role    = "roles/datastore.user"
  member  = "serviceAccount:${google_service_account.api_runtime.email}"
}

resource "google_service_account_iam_member" "deployer_acts_as_api_runtime" {
  service_account_id = google_service_account.api_runtime.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.deployer.email}"
}

# `firebase deploy` pins the secret's latest version into the functions and checks that their
# runtime identity can read it. Granted on this one secret only, and without access to its value.
resource "google_project_iam_custom_role" "secret_deploy_check" {
  project     = var.project_id
  role_id     = "functionsSecretDeployCheck"
  title       = "Check function secrets at deploy"
  description = "Resolve a secret's latest version and read who may access it, without reading its value."
  permissions = [
    "secretmanager.secrets.get",
    "secretmanager.secrets.getIamPolicy",
    "secretmanager.versions.get",
    "secretmanager.versions.list",
  ]
}

resource "google_secret_manager_secret_iam_member" "deployer_checks_key" {
  project   = var.project_id
  secret_id = google_secret_manager_secret.managed_ai_key.secret_id
  role      = google_project_iam_custom_role.secret_deploy_check.id
  member    = "serviceAccount:${google_service_account.deployer.email}"
}
