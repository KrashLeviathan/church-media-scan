# Email alerts (to the billing account's admins) at 50%, 90% and 100% of the monthly budget.
# A budget only alerts; it never stops spending.
resource "google_billing_budget" "monthly" {
  count = var.budget_amount_usd > 0 ? 1 : 0

  billing_account = var.billing_account
  display_name    = "${var.project_id} monthly"

  budget_filter {
    projects = ["projects/${data.google_project.this.number}"]
  }

  amount {
    specified_amount {
      currency_code = "USD"
      units         = tostring(var.budget_amount_usd)
    }
  }

  threshold_rules { threshold_percent = 0.5 }
  threshold_rules { threshold_percent = 0.9 }
  threshold_rules { threshold_percent = 1.0 }

  depends_on = [time_sleep.after_services]
}
