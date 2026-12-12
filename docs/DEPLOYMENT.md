# Deploying Media Scan for Parents

Production runs at **https://churchmediascan.com**.

```
                    Cloudflare DNS (DNS-only records, managed by Terraform)
                    churchmediascan.com      A   199.36.158.100
                    www.churchmediascan.com  A   199.36.158.100  → redirects to apex
                                │
                                ▼
  Browser ───────────▶ Firebase Hosting (GCP project, TLS cert issued by Firebase)
                         ├── static app from web/dist
                         └── /api/lookup ──▶ Cloud Function `lookup` (2nd gen, us-central1)
                                              runs as lookup-fn@ (no IAM roles)

  GitHub Actions ──(OIDC, no keys)──▶ Workload Identity Federation ──▶ github-deployer@ ──▶ firebase deploy
```

Who manages what:

| Piece | Managed by | Changes when |
|---|---|---|
| GCP project, billing link, Terraform state bucket | `scripts/bootstrap-gcp.sh` (once) | never |
| APIs, Firebase, Hosting site, custom domains, IAM, keyless CI auth, budget alert | Terraform in `infra/terraform/` | rarely |
| DNS records in Cloudflare | Terraform in `infra/terraform/cloudflare.tf` | rarely |
| App code (Hosting content + the function) | `firebase deploy`, run by `.github/workflows/deploy.yml` | every release |

Cloudflare records are **DNS-only (grey cloud)**. Firebase Hosting already has a global CDN and
issues its own certificate, and proxying through Cloudflare can stop that certificate from being
issued or renewed.

---

## First deployment

### 0. Tools

```bash
brew install terraform google-cloud-sdk gh
```

Node 22 and `npm install` at the repo root give you the Firebase CLI (`npx firebase`).

### 1. Sign in

```bash
gcloud auth login
```

```bash
gcloud auth application-default login
```

```bash
gh auth login
```

```bash
npx firebase login
```

### 2. Gather three values

Step 5 needs these three values. Write them down as you find them.

**a. Project ID: a name you choose.** This is the ID of the new Google Cloud project the
bootstrap script will create. Pick something like `churchmediascan-prod`: 6–30 characters,
lowercase letters, digits and hyphens, starting with a letter. It has to be unique across all of
Google Cloud, so if the script says it's taken, pick another. It also becomes the app's free
backup URL, `https://<project-id>.web.app`, and it can't be changed later.

**b. Billing account ID: the Google Cloud account that pays the bill.** Cloud Functions only run
on projects with billing turned on (Firebase calls this the "Blaze" plan). At this app's traffic
the cost should be pennies a month. List your billing accounts:

```bash
gcloud billing accounts list
```

```
ACCOUNT_ID            NAME                OPEN  MASTER_ACCOUNT_ID
01A2B3-C4D5E6-F7A8B9  My Billing Account  True
```

You want the `ACCOUNT_ID` of an account where `OPEN` is `True`, e.g. `01A2B3-C4D5E6-F7A8B9`.
If the list is empty, create one at https://console.cloud.google.com/billing (it asks for a credit
card), then run the command again.

**c. Cloudflare zone ID: Cloudflare's internal ID for churchmediascan.com.** Cloudflare calls each
domain you manage a "zone". To find its ID: log in at https://dash.cloudflare.com, click
**churchmediascan.com** in the list of domains to open its **Overview** page, and scroll down the
right-hand column to the **API** section. Copy the **Zone ID**: 32 letters and digits, like
`023e105f4ecef8ad9ca31a8372d0c353`. Don't use the "Account ID" just below it.

### 3. Create a Cloudflare API token

Cloudflare dashboard → My Profile → API Tokens → Create Token → "Edit zone DNS" template →
Zone Resources: *Include → Specific zone → churchmediascan.com* → Create. Copy the token; you
only see it once. Keep it in your password manager, not in the repo.

### 4. Remove conflicting DNS records

In Cloudflare → churchmediascan.com → DNS → Records, delete any existing `A`, `AAAA` or `CNAME`
records for `churchmediascan.com` and `www` (a new registration may have parking records).
Terraform creates the right ones, and Firebase won't verify the domain while stray `AAAA` records
point elsewhere. Leave any other records alone.

### 5. Bootstrap the project

From the repository root, run the script with the three values from step 2, in this order:

```bash
scripts/bootstrap-gcp.sh <project-id> <billing-account-id> <cloudflare-zone-id>
```

For example, with the sample values from step 2:

```bash
scripts/bootstrap-gcp.sh churchmediascan-prod 01A2B3-C4D5E6-F7A8B9 023e105f4ecef8ad9ca31a8372d0c353
```

The script is safe to re-run if it stops partway (e.g. the project ID was taken). It creates the
project, links billing, creates the `<project-id>-tfstate` bucket, and writes
`infra/terraform/backend.hcl`, `infra/terraform/terraform.tfvars` (both git-ignored) and a `prod`
alias in `.firebaserc`. Commit the `.firebaserc` change; the project ID is not a secret.

Review `terraform.tfvars` and add overrides if you want them (see `terraform.tfvars.example`), such
as `budget_amount_usd` (default $10/month alert).

### 6. Apply Terraform

```bash
export CLOUDFLARE_API_TOKEN=<token from step 3>
```

```bash
cd infra/terraform && terraform init -backend-config=backend.hcl && terraform apply
```

Then commit `infra/terraform/.terraform.lock.hcl`, which `init` creates, so everyone uses the same
provider versions.

### 7. Connect GitHub Actions

```bash
scripts/set-github-vars.sh
```

This stores three non-secret repository variables (`GCP_PROJECT_ID`,
`GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_DEPLOY_SERVICE_ACCOUNT`) and creates the `production`
environment, which may only deploy from `v*` tags and the `main` branch. GCP only hands out
credentials to jobs running in that environment in this repository. No service account keys exist
anywhere.

Optional: GitHub → Settings → Environments → production → *Required reviewers* to make every
deploy wait for your click.

### 8. Deploy the app

Commit and push this setup to `main`, then cut the first release:

```bash
npm run release -- patch
```

Watch it under GitHub → Actions → Deploy. When it's green the app is live at
`https://<project-id>.web.app`.

(You can also deploy from your machine with `npm run deploy`, which uses the `prod` alias and your
own `firebase login`.)

### 9. Wait for the custom domain

Firebase verifies the DNS records and issues the certificate for churchmediascan.com. This usually
takes minutes, and can take up to 24 hours. Check progress with:

```bash
terraform -chdir=infra/terraform apply -refresh-only -auto-approve && terraform -chdir=infra/terraform output firebase_dns_requirements
```

You're done when `host_state` is `HOST_ACTIVE` and `cert_state` is `CERT_ACTIVE` for both names, or
when the Firebase console → Hosting shows the domains as *Connected*.

---

## Releasing new versions

From an up-to-date, clean `main`:

```bash
npm run release -- patch
```

Use `minor` or `major` as appropriate. The script bumps `package.json`, commits `Release vX.Y.Z`,
tags `vX.Y.Z` and pushes. The tag starts the Deploy workflow, which:

1. runs the whole CI suite (typecheck, unit tests, emulator and Playwright tests),
2. builds and runs `firebase deploy --only hosting,functions`, labelled with the tag,
3. smoke-tests the home page and `/api/lookup` on the live site.

Deploys never overlap; a second one waits for the first.

**Deploy without a release:** GitHub → Actions → Deploy → *Run workflow*. Pick `main` or a tag,
choose `hosting` (fast, front-end only), `functions`, or both. "Skip tests" exists for emergencies.

**Roll back the front end:** Firebase console → Hosting → Release history → ⋮ → *Rollback* (instant),
or run *Run workflow* on the previous tag. To roll back the function, run the workflow on the
previous tag with `functions` selected.

## Changing infrastructure

Edit `infra/terraform/*.tf`, then:

```bash
export CLOUDFLARE_API_TOKEN=<token>
```

```bash
cd infra/terraform && terraform plan && terraform apply
```

CI runs `terraform fmt -check` and `terraform validate` on every push and pull request (no
credentials needed). `terraform apply` itself is run by hand: infrastructure changes are rare and
deserve a human reading the plan.

Things to keep in step:

- **Function region:** `region` in `terraform.tfvars`, `setGlobalOptions` in
  `functions/src/index.ts`, and the rewrite in `firebase.json`.
- **New Google API used by the function:** add it to `local.services` in `main.tf`.
- **Function needs to read a secret** (e.g. a TMDB key via `defineSecret()`): grant
  `roles/secretmanager.secretAccessor` on that secret to `lookup-fn@` and
  `roles/secretmanager.viewer` to the deployer, and enable `secretmanager.googleapis.com`.
- **Adding email to the domain:** set `lock_down_email = false` first; it publishes SPF/DMARC
  records saying the domain sends no mail.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `terraform apply`: *Error 409 … site already exists* | The default Hosting site was created elsewhere (e.g. the console). Import it: `terraform import google_firebase_hosting_site.default projects/<id>/sites/<id>`, then apply again. |
| `terraform apply`: *quota project* / *API not enabled on project …* | Run `gcloud auth application-default set-quota-project <project-id>`. |
| `terraform apply`: compute service account not found | The Compute API was still provisioning. Run `terraform apply` again. |
| Cloudflare: *record already exists* | Delete the old record in the Cloudflare dashboard (step 4), or import it with `terraform import`. |
| Deploy job: *Unable to acquire impersonated credentials* / *permission denied on WIF* | The job isn't in the `production` environment, or ran from a branch other than `main`/a `v*` tag, or the repository variables are missing. Re-run `scripts/set-github-vars.sh`. |
| Deploy job: *missing permission … actAs* | Check that `iam.tf` was applied; the deployer needs `serviceAccountUser` on `lookup-fn@` and on the default compute service account. |
| Domain stuck in *needs setup* | Ensure there are no extra `A`/`AAAA`/`CNAME` records for the name and the records are grey-cloud (DNS-only). Compare with `terraform output firebase_dns_requirements`. |
| Site is up but not in search results | `web/public/robots.txt` disallows all crawlers. Change it if you want the site indexed. |

## Costs and limits

- Firebase Hosting: free tier covers 10 GB storage and 360 MB/day transfer.
- Cloud Functions: `maxInstances: 5`, 256 MiB, 15 s timeout, and Hosting's CDN caches lookup
  results for a day. Free tier covers 2M invocations/month.
- A budget alert emails the billing account admins at 50 %, 90 % and 100 % of
  `budget_amount_usd`. It warns; it does not stop spending.
- AI calls are paid by each parent's own API key, never by this project.
