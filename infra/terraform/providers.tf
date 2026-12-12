# Both Google providers bill API quota to the app's own project. Without this, calls made with
# user credentials (gcloud auth application-default login) to the Firebase and Budgets APIs fail.
provider "google" {
  project               = var.project_id
  region                = var.region
  user_project_override = true
  billing_project       = var.project_id
}

provider "google-beta" {
  project               = var.project_id
  region                = var.region
  user_project_override = true
  billing_project       = var.project_id
}

# Reads CLOUDFLARE_API_TOKEN from the environment. The token needs Zone → DNS → Edit on the zone.
provider "cloudflare" {}
