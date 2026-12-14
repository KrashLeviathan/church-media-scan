#!/usr/bin/env bash
# Copies Terraform outputs into the GitHub repository's Actions variables and creates the
# "production" environment that deploy jobs run in. None of these values are secrets:
# access is granted by Workload Identity Federation, not by a key.
#
# Usage: scripts/set-github-vars.sh     (after `terraform apply`; needs `gh auth login`)
#
# Optional settings for sign-in and the included AI are copied from the environment when set,
# e.g. ADMIN_EMAILS=you@example.com MANAGED_AI_PROVIDER=gemini scripts/set-github-vars.sh
# (see docs/DEPLOYMENT.md, "Accounts and the included AI"). Unset ones are left as they are.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
tf() { terraform -chdir="$ROOT/infra/terraform" output -raw "$1"; }

REPO=$(gh repo view --json nameWithOwner -q .nameWithOwner)
echo "Repository: $REPO"

gh variable set GCP_PROJECT_ID --repo "$REPO" --body "$(tf project_id)"
gh variable set GCP_WORKLOAD_IDENTITY_PROVIDER --repo "$REPO" --body "$(tf workload_identity_provider)"
gh variable set GCP_DEPLOY_SERVICE_ACCOUNT --repo "$REPO" --body "$(tf deployer_service_account)"

for name in ADMIN_EMAILS MANAGED_AI_ENABLED MANAGED_AI_PROVIDER MANAGED_AI_MODEL MANAGED_AI_REVIEW_MODEL MANAGED_AI_DECISION_MODEL DAILY_REQUEST_LIMIT GUEST_GUIDES_PER_DAY APP_ORIGINS GA_MEASUREMENT_ID; do
  if [[ -n "${!name:-}" ]]; then
    gh variable set "$name" --repo "$REPO" --body "${!name}"
  fi
done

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
