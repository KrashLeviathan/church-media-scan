# DNS for Firebase Hosting. Records are DNS-only (grey cloud): Firebase issues and renews the TLS
# certificate itself, which needs requests to reach Google directly, and serves through its own CDN.
#
# These values match what Firebase asks for when you connect a domain (one A record plus a
# hosting-site TXT record per hostname). `terraform output firebase_dns_requirements` shows what
# Firebase currently wants, if it ever changes.

locals {
  firebase_hosting_ip = "199.36.158.100"

  hosting_hostnames = concat([var.domain], var.redirect_www ? ["www.${var.domain}"] : [])
}

resource "cloudflare_dns_record" "hosting_a" {
  for_each = toset(local.hosting_hostnames)

  zone_id = var.cloudflare_zone_id
  name    = each.value
  type    = "A"
  content = local.firebase_hosting_ip
  ttl     = 1 # automatic
  proxied = false
  comment = "Firebase Hosting (managed by Terraform)"
}

resource "cloudflare_dns_record" "hosting_txt" {
  for_each = toset(local.hosting_hostnames)

  zone_id = var.cloudflare_zone_id
  name    = each.value
  type    = "TXT"
  content = "\"hosting-site=${google_firebase_hosting_site.default.site_id}\""
  ttl     = 1
  comment = "Firebase Hosting ownership (managed by Terraform)"
}

# The domain sends no email: tell receivers to reject anything claiming to come from it.
resource "cloudflare_dns_record" "spf" {
  count = var.lock_down_email ? 1 : 0

  zone_id = var.cloudflare_zone_id
  name    = var.domain
  type    = "TXT"
  content = "\"v=spf1 -all\""
  ttl     = 1
  comment = "No mail sent from this domain (managed by Terraform)"
}

resource "cloudflare_dns_record" "dmarc" {
  count = var.lock_down_email ? 1 : 0

  zone_id = var.cloudflare_zone_id
  name    = "_dmarc.${var.domain}"
  type    = "TXT"
  content = "\"v=DMARC1; p=reject; sp=reject; adkim=s; aspf=s\""
  ttl     = 1
  comment = "No mail sent from this domain (managed by Terraform)"
}
