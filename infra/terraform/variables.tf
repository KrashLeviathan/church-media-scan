variable "project_id" {
  description = "GCP / Firebase project ID (created by scripts/bootstrap-gcp.sh)."
  type        = string
}

variable "region" {
  description = "Region of the Cloud Function. Must match setGlobalOptions in functions/src/index.ts and the rewrite in firebase.json."
  type        = string
  default     = "us-central1"
}

variable "billing_account" {
  description = "Billing account ID (XXXXXX-XXXXXX-XXXXXX). Used only for the budget alert."
  type        = string
}

variable "budget_amount_usd" {
  description = "Monthly budget alert in USD for the project. Set to 0 to skip creating a budget."
  type        = number
  default     = 10
}

variable "domain" {
  description = "Apex domain served by Firebase Hosting."
  type        = string
  default     = "churchmediascan.com"
}

variable "redirect_www" {
  description = "Also serve www.<domain>, redirecting to the apex."
  type        = bool
  default     = true
}

variable "cloudflare_zone_id" {
  description = "Cloudflare zone ID of the domain (Cloudflare dashboard → the domain → Overview → API section)."
  type        = string
}

variable "lock_down_email" {
  description = "Publish SPF/DMARC records that say this domain sends no email, so it cannot be spoofed. Turn off if you add email to the domain."
  type        = bool
  default     = true
}

variable "github_repository" {
  description = "GitHub repository (owner/name) allowed to deploy through Workload Identity Federation."
  type        = string
  default     = "KrashLeviathan/church-media-scan"
}

variable "github_environment" {
  description = "GitHub Actions environment that deploy jobs must run in to get GCP credentials."
  type        = string
  default     = "production"
}
