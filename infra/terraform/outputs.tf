output "project_id" {
  value = var.project_id
}

output "hosting_default_url" {
  value = "https://${google_firebase_hosting_site.default.site_id}.web.app"
}

output "site_url" {
  value = "https://${var.domain}"
}

output "ai_function_url" {
  description = "Where the web app calls the included-AI proxy. The deploy workflow builds it the same way."
  value       = "https://${var.region}-${var.project_id}.cloudfunctions.net/ai"
}

output "workload_identity_provider" {
  description = "Set as the GitHub variable GCP_WORKLOAD_IDENTITY_PROVIDER."
  value       = google_iam_workload_identity_pool_provider.github.name
}

output "deployer_service_account" {
  description = "Set as the GitHub variable GCP_DEPLOY_SERVICE_ACCOUNT."
  value       = google_service_account.deployer.email
}

output "firebase_dns_requirements" {
  description = "What Firebase says the DNS should look like, and its current host and certificate state."
  value = {
    for d in concat([google_firebase_hosting_custom_domain.apex], google_firebase_hosting_custom_domain.www) :
    d.custom_domain => {
      host_state      = d.host_state
      ownership_state = d.ownership_state
      cert_state      = try(d.cert[0].state, null)
      required_dns    = d.required_dns_updates
    }
  }
}
