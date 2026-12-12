#!/usr/bin/env bash
# Copies Terraform outputs into the GitHub repository's Actions variables and creates the
# "production" environment that deploy jobs run in. None of these values are secrets:
# access is granted by Workload Identity Federation, not by a key.
#
# Usage: scripts/set-github-vars.sh     (after `terraform apply`; needs `gh auth login`)
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
tf() { terraform -chdir="$ROOT/infra/terraform" output -raw "$1"; }

REPO=$(gh repo view --json nameWithOwner -q .nameWithOwner)
echo "Repository: $REPO"

gh variable set GCP_PROJECT_ID --repo "$REPO" --body "$(tf project_id)"
gh variable set GCP_WORKLOAD_IDENTITY_PROVIDER --repo "$REPO" --body "$(tf workload_identity_provider)"
gh variable set GCP_DEPLOY_SERVICE_ACCOUNT --repo "$REPO" --body "$(tf deployer_service_account)"

# Only v* tags and the main branch may deploy to production.
gh api -X PUT "repos/$REPO/environments/production" --input - >/dev/null <<'JSON'
{ "deployment_branch_policy": { "protected_branches": false, "custom_branch_policies": true } }
JSON
existing=$(gh api "repos/$REPO/environments/production/deployment-branch-policies" -q '.branch_policies[] | "\(.type):\(.name)"')
for policy in "tag:v*" "branch:main"; do
  if grep -qx "$policy" <<<"$existing"; then continue; fi
  gh api -X POST "repos/$REPO/environments/production/deployment-branch-policies" \
    -f name="${policy#*:}" -f type="${policy%%:*}" >/dev/null
done

echo "Done:"
gh variable list --repo "$REPO"
echo "Environment 'production' may deploy from: tag v*, branch main"
