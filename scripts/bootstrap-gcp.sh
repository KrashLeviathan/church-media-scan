#!/usr/bin/env bash
# One-time setup of the things Terraform needs before it can run:
#   - the GCP project, linked to a billing account (Cloud Functions need the Blaze plan)
#   - a versioned GCS bucket for Terraform state
#   - infra/terraform/backend.hcl and terraform.tfvars
#   - the "prod" alias in .firebaserc, used by `npm run deploy`
#
# Usage: scripts/bootstrap-gcp.sh <project-id> <billing-account-id> <cloudflare-zone-id>
# Safe to re-run: each step is skipped when it is already done.
set -euo pipefail

if [[ $# -ne 3 ]]; then
  echo "Usage: $0 <project-id> <billing-account-id> <cloudflare-zone-id>" >&2
  echo "  Billing accounts: gcloud billing accounts list" >&2
  exit 1
fi

PROJECT_ID=$1
BILLING_ACCOUNT=$2
ZONE_ID=$3
REGION=us-central1
BUCKET="${PROJECT_ID}-tfstate"
ROOT=$(cd "$(dirname "$0")/.." && pwd)
TF_DIR="$ROOT/infra/terraform"

step() { printf '\n\033[1m▶ %s\033[0m\n' "$*"; }

step "Project $PROJECT_ID"
if gcloud projects describe "$PROJECT_ID" >/dev/null 2>&1; then
  echo "exists"
else
  gcloud projects create "$PROJECT_ID" --name="Church Media Scan"
fi

step "Billing"
if [[ "$(gcloud billing projects describe "$PROJECT_ID" --format='value(billingEnabled)')" == "True" ]]; then
  echo "already linked"
else
  gcloud billing projects link "$PROJECT_ID" --billing-account="$BILLING_ACCOUNT"
fi

step "Bootstrap APIs"
gcloud services enable --project="$PROJECT_ID" \
  serviceusage.googleapis.com cloudresourcemanager.googleapis.com storage.googleapis.com \
  firebase.googleapis.com billingbudgets.googleapis.com

step "Terraform state bucket gs://$BUCKET"
if gcloud storage buckets describe "gs://$BUCKET" >/dev/null 2>&1; then
  echo "exists"
else
  gcloud storage buckets create "gs://$BUCKET" --project="$PROJECT_ID" --location="$REGION" \
    --uniform-bucket-level-access --public-access-prevention
  gcloud storage buckets update "gs://$BUCKET" --versioning
fi

step "Application Default Credentials quota project"
gcloud auth application-default set-quota-project "$PROJECT_ID" ||
  echo "  ↳ run 'gcloud auth application-default login' first, then re-run this script"

step "Terraform config files"
if [[ -f "$TF_DIR/backend.hcl" ]]; then
  echo "backend.hcl exists, leaving it alone"
else
  printf 'bucket = "%s"\n' "$BUCKET" >"$TF_DIR/backend.hcl"
  echo "wrote infra/terraform/backend.hcl"
fi
if [[ -f "$TF_DIR/terraform.tfvars" ]]; then
  echo "terraform.tfvars exists, leaving it alone"
else
  cat >"$TF_DIR/terraform.tfvars" <<TFVARS
project_id         = "$PROJECT_ID"
billing_account    = "$BILLING_ACCOUNT"
cloudflare_zone_id = "$ZONE_ID"
TFVARS
  echo "wrote infra/terraform/terraform.tfvars"
fi

step "Firebase alias 'prod' in .firebaserc"
node -e '
  const fs = require("fs"); const f = process.argv[1];
  const rc = JSON.parse(fs.readFileSync(f, "utf8"));
  rc.projects.prod = process.argv[2];
  fs.writeFileSync(f, JSON.stringify(rc, null, 2) + "\n");
' "$ROOT/.firebaserc" "$PROJECT_ID"
cat "$ROOT/.firebaserc"

step "Done. Next:"
cat <<NEXT
  export CLOUDFLARE_API_TOKEN=...   # Zone → DNS → Edit on churchmediascan.com
  cd infra/terraform
  terraform init -backend-config=backend.hcl
  terraform apply
NEXT
