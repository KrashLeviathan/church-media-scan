# The default Hosting site has the same ID as the project, so it is served at
# https://<project_id>.web.app. firebase.json names no site, so `firebase deploy` targets it.
# If the site already exists (for example after opening Hosting in the Firebase console), import it:
#   terraform import google_firebase_hosting_site.default projects/<project_id>/sites/<project_id>
resource "google_firebase_hosting_site" "default" {
  provider = google-beta
  project  = var.project_id
  site_id  = var.project_id

  # Hosting serves this web app's config at /__/firebase/init.json (used by Google sign-in).
  app_id = google_firebase_web_app.default.app_id

  depends_on = [google_firebase_project.this]
}

resource "google_firebase_hosting_custom_domain" "apex" {
  provider      = google-beta
  project       = var.project_id
  site_id       = google_firebase_hosting_site.default.site_id
  custom_domain = var.domain

  # Don't block `terraform apply` while DNS propagates and the certificate is issued.
  wait_dns_verification = false
}

resource "google_firebase_hosting_custom_domain" "www" {
  count = var.redirect_www ? 1 : 0

  provider        = google-beta
  project         = var.project_id
  site_id         = google_firebase_hosting_site.default.site_id
  custom_domain   = "www.${var.domain}"
  redirect_target = var.domain

  wait_dns_verification = false

  depends_on = [google_firebase_hosting_custom_domain.apex]
}
