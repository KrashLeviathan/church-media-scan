# Deploying Media Scan for Parents

Production runs at **https://churchmediascan.com**.

```
                    Cloudflare DNS (DNS-only records, managed by Terraform)
                    churchmediascan.com      A   199.36.158.100
                    www.churchmediascan.com  A   199.36.158.100  → redirects to apex
                                │
                                ▼
  Browser ───────────▶ Firebase Hosting (GCP project, TLS cert issued by Firebase)
     │                   ├── static app from web/dist
     │                   ├── /__/auth/*, /__/firebase/init.json  (Google sign-in, Firebase Auth)
     │                   ├── /api/lookup ──▶ Cloud Function `lookup` (2nd gen, us-central1)
     │                   │                    runs as lookup-fn@ (no IAM roles)
     │                   └── /api/** ─────▶ Cloud Function `api` (session, admin,   runs as api-fn@: Firestore only
     │                                          saved guides)
     └── included AI ──────────────────────▶ Cloud Function `ai` (called directly)   runs as app-fn@: Firestore
                                              └▶ AI provider (Gemini by default)      + the AI key secret

  Firestore scans/{id} created ──(Eventarc)──▶ Cloud Function `scanWorker`            runs as app-fn@ too
     (background scans, from /api/scans)          └▶ AI provider, then guides/{key}

  GitHub Actions ──(OIDC, no keys)──▶ Workload Identity Federation ──▶ github-deployer@ ──▶ firebase deploy
```

Who manages what:

| Piece | Managed by | Changes when |
|---|---|---|
| GCP project, billing link, Terraform state bucket | `scripts/bootstrap-gcp.sh` (once) | never |
| APIs, Firebase, Hosting site, custom domains, IAM, keyless CI auth, budget alert | Terraform in `infra/terraform/` | rarely |
| DNS records in Cloudflare | Terraform in `infra/terraform/cloudflare.tf` | rarely |
| Firestore database, rules and TTL policies (saved guides), AI key secret (placeholder), web app config | Terraform in `infra/terraform/accounts.tf` | rarely |
| App code (Hosting content + the functions) | `firebase deploy`, run by `.github/workflows/deploy.yml` | every release |
| Admins, whether the included AI is on, AI provider and models | GitHub Actions variables, read at deploy | when you change them |
| Google sign-in provider, authorized domains, OAuth redirect URIs | Firebase and Google Cloud consoles (step 10) | once |
| The AI key itself | `gcloud secrets versions add` (step 10) | when you rotate it |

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

### 10. Accounts and the included AI

Bring-your-own-key works without any of this. These steps let people sign in with Google and let the
ones you approve use the site's own AI key. Terraform already created the Firestore database, the
`MANAGED_AI_API_KEY` secret (holding a `not-set` placeholder) and the web app config.

**Turn on Google sign-in.** Firebase console → your project → Authentication → *Get started* →
Sign-in method → **Google** → Enable, pick a support email → Save.

**Allow the custom domain.** Authentication → Settings → *Authorized domains* → Add
`churchmediascan.com`. (`<project-id>.web.app` and `.firebaseapp.com` are already there.)

**Allow the sign-in redirect.** The site signs people in through its own `/__/auth/handler` page, so
Google must know those addresses. Google Cloud console (with this project selected) → **Google Auth
Platform** → **Clients** (https://console.cloud.google.com/auth/clients) → *Web client (auto created by
Google Service)* → Authorized redirect URIs → *Add URI* for each of these, then *Save*:

```
https://churchmediascan.com/__/auth/handler
https://<project-id>.web.app/__/auth/handler
```

The client appears there only after Google sign-in is enabled in Firebase (the step above), and a
change can take from a few minutes to a few hours to apply. Also check Google Auth Platform → Audience: if the app's publishing status is *Testing*, only listed
test users can sign in. *Publish app* (sign-in asks only for name, email and photo, so Google doesn't
need to review it).

**Choose the admins.** Admins come from a repository variable, not from the code (this repository is
public). Comma-separate several:

```bash
gh variable set ADMIN_EMAILS --body "you@gmail.com"
```

**Optionally choose the provider.** The included AI defaults to Gemini. Admins choose the model for
each stop of the scan page's slider, with fallbacks, on `/admin` → Settings → Models (see the README,
"Models, fallbacks and failures"). The model variables below only change the defaults admins start
from:

```bash
gh variable set MANAGED_AI_PROVIDER --body "anthropic"      # gemini | anthropic | openai
gh variable set MANAGED_AI_MODEL --body "claude-haiku-5-5"
gh variable set MANAGED_AI_REVIEW_MODEL --body "claude-opus-5-5"
gh variable set MANAGED_AI_DECISION_MODEL --body "gemini-decision-1"  # Gemini only: the quickest stop's Decisions API model
gh variable set DAILY_REQUEST_LIMIT --body "60"             # default per-person limit; editable on /admin
```

With Gemini, the slider's quickest stop answers its quick questions with the Decisions API
(`gemini-decision-1` by default). Admins can also switch the whole included AI off and on again under
`/admin` → Settings, without a redeploy.

A scan makes three requests (identify, research, review), so 60 a day is about 20 guides per person.

**Add the AI key.** Create a key with the provider (and give it a monthly spending limit there),
then add it as a new version of the secret. `read -s` keeps it out of your shell history:

```bash
read -rs KEY && printf %s "$KEY" | gcloud secrets versions add MANAGED_AI_API_KEY --project <project-id> --data-file=- && unset KEY
```

**Switch the included AI on.** The site shows it only while this is `true`. It's a setting rather than
a check on the key because only the `ai` function may read the key; `api`, which tells the browser
whether the included AI is available, can't:

```bash
gh variable set MANAGED_AI_ENABLED --body "true"
```

To switch the included AI off again, set it to `false` and redeploy the functions.

**Deploy the functions** so they pick up the key and the settings (a deploy pins the secret's latest
version): GitHub → Actions → Deploy → *Run workflow* → `functions`, or cut a release.

**Try it.** Sign in on the site with an admin account, open the account menu → *Admin*, and give
someone access on the People tab. Anyone else who signs in is told to ask an admin, and can still use
their own key. The admin page also shows requests, tokens and estimated costs, from prices on
*Settings*. Prices for current Claude, Gemini and OpenAI models are built in (as of December 2026);
check them against the provider's pricing page, and add any model that the page says has no price. Estimates are a guide; the provider's billing page (linked on
the Usage tab) is the real bill.

**Rotate the key:** add a new version as above, redeploy the functions, then disable the old version:
`gcloud secrets versions disable <old-version> --secret MANAGED_AI_API_KEY --project <project-id>`.

### 11. Google Analytics (optional)

The site works without it, and it is off unless you turn it on. The admin page's **Performance** tab
already shows scan times and feedback from the site's own records; Google Analytics adds visitors,
pages and how people move through the app.

1. In [Google Analytics](https://analytics.google.com/), create a GA4 property and a **Web** data
   stream for `https://churchmediascan.com`. Copy its measurement ID (`G-…`).
2. In the data stream's **Enhanced measurement** settings, turn off **Page changes based on browser
   history events** (the app sends its own page views, with guide keys taken out of the address) and
   **Form interactions**. Under Admin → Data collection, leave **Google signals** off.
3. Set the variable and cut a release (or run the Deploy workflow with `hosting`):

   ```bash
   gh variable set GA_MEASUREMENT_ID --body "G-XXXXXXXXXX"
   ```

   The deploy then adds Google's hosts to the page's CSP (`scripts/analytics-csp.mjs`) and builds the
   app with the ID. The About page tells visitors the site uses Google Analytics.

What it sends (`web/src/lib/analytics.ts`): page views named for the page ("Scan", "Guide", "History"),
with addresses that have guide keys, queries and fragments removed (`/r/<key>` becomes `/r/:guide`);
and the events `scan_start` (stop, included AI or own key, photo or typed), `scan_step` (stop, phase,
outcome, seconds), `share` (method), `guide_feedback` (thumbs up or down) and `full_guide_from_quick`.
Never a title, a comment, a key or an email. Advertising features are off, and browsers that send
Do Not Track or Global Privacy Control are not counted. GA sets its usual first-party cookies; if
you need a consent banner where you operate, add one before turning this on.

To turn it off: `gh variable delete GA_MEASUREMENT_ID` and deploy `hosting`.

---

## Monitoring

The admin page (`/admin`) covers the app's own records:

- **Usage & costs:** included-AI requests, tokens, estimated cost, and models that keep failing.
- **Performance:** how long scans take in people's browsers (every scan, own key or included AI, per
  stop and phase, median and 90th percentile), the included AI's response time per step and model,
  and the thumbs up or down people give guides, with reasons, comments and a link to each guide.
  The tab ends with links to everything below.

Elsewhere (the Performance tab links each one for this project):

| Where | What to look at |
|---|---|
| [Google Analytics](https://analytics.google.com/) | Visitors, pages and the app's events, if you turned it on (step 11). |
| Google Cloud console → **Cloud Run** | Each function (`ai`, `api`, `lookup`) → Metrics: request count, latency, 4xx/5xx, instance count, memory and CPU. The `ai` function's latency is what the included AI's guides wait on. |
| Google Cloud console → **Logging** → Logs Explorer | Warnings and errors, e.g. `resource.labels.service_name="ai" AND textPayload:"upstream error"` for what the provider said. |
| Google Cloud console → **Error Reporting** | Crashes in the functions, grouped. |
| Google Cloud console → **Monitoring** → Alerting | Not set up by Terraform. Worth adding: an alert on the `ai` service's 5xx rate or p95 latency, and an uptime check on `https://churchmediascan.com/`. |
| Firebase console → **Hosting** and **Firestore** → Usage | Traffic and bandwidth; database reads, writes and storage against the free tier. |
| Google Cloud console → **Billing** | Real costs and the budget alert (`infra/terraform/budget.tf`). |
| The AI provider's console | The site key's usage, errors, rate limits and bill: [Google AI Studio](https://aistudio.google.com/usage), [Claude Console](https://platform.claude.com/usage) or [OpenAI](https://platform.openai.com/usage). |
| [PageSpeed Insights](https://pagespeed.web.dev/) | Page load speed and Core Web Vitals from real Chrome users, once there are enough. |
| GitHub → **Actions** | CI and deploy runs, including the post-deploy smoke test. |

---

## Releasing new versions

From an up-to-date, clean `main`:

```bash
npm run release -- patch
```

Use `minor` or `major` as appropriate. The script bumps `package.json`, commits `Release vX.Y.Z`,
tags `vX.Y.Z` and pushes. The tag starts the Deploy workflow, which:

1. runs the whole CI suite (typecheck, unit tests, emulator and Playwright tests),
2. writes the function settings (`ADMIN_EMAILS` and the others above) from repository variables,
   checks the CSP allows the `ai` function, builds, and runs
   `firebase deploy --only hosting,functions`, labelled with the tag,
3. smoke-tests the home page, `/api/lookup`, `/api/session`, the `ai` function's CORS and the
   sign-in config on the live site.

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
- **Project ID and the `ai` function's address:** `connect-src` in `firebase.json` names
  `https://us-central1-<project-id>.cloudfunctions.net`. The deploy fails early if it doesn't match.
- **New Google API used by a function:** add it to `local.services` in `main.tf`.
- **Function needs to read a secret** (e.g. a TMDB key via `defineSecret()`): copy the pattern in
  `accounts.tf`: the secret, `roles/secretmanager.secretAccessor` on it for the function's runtime
  account, and the `functionsSecretDeployCheck` role on it for the deployer. Give the function's
  `serviceAccount` as a full email (see `functions/src/index.ts`).
- **Function stops using its last secret:** give it `secrets: []` rather than removing the option.
  `firebase deploy` leaves a function's secrets as they were when the option is missing, so the old
  secret stays bound (see `api` in `functions/src/index.ts`).
- **Adding email to the domain:** set `lock_down_email = false` first; it publishes SPF/DMARC
  records saying the domain sends no mail.
- **Moving or forking the repository:** GCP gives deploy credentials only to the repository whose
  name *and* numeric IDs match `github_repository`, `github_repository_id` and
  `github_repository_owner_id` in `variables.tf`. Update all three, and `terraform apply`.

## Hardening checklist

Settings that live outside this repository. Check them once after the first deployment.

- **Protect releases.** A pushed `v*` tag deploys. GitHub → Settings → Rules → add a tag ruleset for
  `v*` that only you can bypass, and under Environments → production add yourself as a *Required
  reviewer*, so a deploy waits for your click.
- **Restrict the browser API key to Firebase Auth.** Google Cloud console → APIs & Services →
  Credentials → *Browser key (auto created by Firebase)* → API restrictions → *Restrict key* → allow
  only Identity Toolkit API and Token Service API. Don't add *website* (HTTP referrer) restrictions:
  the site sends `Referrer-Policy: no-referrer`, so they would block sign-in.
- **Remove `localhost` from Authentication → Settings → Authorized domains.** Local development uses
  the Auth emulator and a demo project, never production sign-in.
- **Spending limits** on the included AI's key with its provider (step 10), and the budget alert.
- **Code security.** GitHub → Settings → Code security: turn on *Secret scanning* and *Push
  protection*, *Dependabot alerts* and *Dependabot security updates* (`.github/dependabot.yml`
  handles the weekly version updates), and *Code scanning → CodeQL analysis → Default setup*
  (JavaScript/TypeScript and Actions).

## Troubleshooting

| Symptom | Fix |
|---|---|
| `terraform apply`: *Error 409 … site already exists* | The default Hosting site was created elsewhere (e.g. the console). Import it: `terraform import google_firebase_hosting_site.default projects/<id>/sites/<id>`, then apply again. |
| `terraform apply`: *quota project* / *API not enabled on project …* | Run `gcloud auth application-default set-quota-project <project-id>`. |
| `terraform apply`: compute service account not found | The Compute API was still provisioning. Run `terraform apply` again. |
| Cloudflare: *record already exists* | Delete the old record in the Cloudflare dashboard (step 4), or import it with `terraform import`. |
| Deploy job: *Unable to acquire impersonated credentials* / *permission denied on WIF* | The job isn't in the `production` environment, or ran from a branch other than `main`/a `v*` tag, or the repository variables are missing. Re-run `scripts/set-github-vars.sh`. |
| Deploy job: *missing permission … actAs* | Check that `iam.tf` and `accounts.tf` were applied; the deployer needs `serviceAccountUser` on `lookup-fn@`, `api-fn@`, `app-fn@` and the default compute service account. |
| Deploy job: *Could not create or update Cloud Run service … Permission denied on secret … for Revision service account* | The function still has a secret bound from an earlier deploy that its account may not read. If it no longer needs the secret, set `secrets: []` on it (see above) and deploy again; otherwise grant that account access to the secret in `accounts.tf`. |
| Deploy job: *… eventarc …* permission denied, or *We failed to modify the IAM policy for the project* | `scanWorker` is started by a Firestore trigger. Apply Terraform (`iam.tf`, `accounts.tf`): the deployer needs `eventarc.developer`, the default compute account and `app-fn@` need `eventarc.eventReceiver` and `run.invoker`, and Pub/Sub's service agent `serviceAccountTokenCreator`. The first deploy of a trigger in a project can also fail while Eventarc's service agent is being set up; wait a few minutes and deploy again. |
| Background scans never start (stuck at "Waiting to start") | Check that `scanWorker` deployed and has a trigger (Console → Eventarc → Triggers) and look at its logs: `gcloud logging read 'resource.labels.service_name="scanworker"' --project <project-id> --limit 20`. After 10 minutes the scan shows as failed in History. To stop new ones, turn the `backgroundScans` flag off on `/admin`; scans then run in the browser again. |
| Deploy job: *Failed to validate secret versions* | `terraform apply` hasn't created `MANAGED_AI_API_KEY` and its placeholder yet, or every version is disabled. |
| Sign-in: *This domain isn't authorized* | Add the domain under Authentication → Settings → Authorized domains (step 10). |
| Sign-in popup: *redirect_uri_mismatch* | Add `https://<domain>/__/auth/handler` to the OAuth client's redirect URIs (step 10). |
| Sign-in popup: *Access blocked … has not completed the Google verification process* | The OAuth app is in *Testing*. Publish it, or add the person as a test user (step 10). |
| Signed in, but "the included AI isn't available right now" | An admin switched it off (`/admin` → Settings), or `MANAGED_AI_ENABLED` isn't `true` (Settings says the deployment hasn't turned the key on), or the secret still holds only the placeholder, or the functions weren't redeployed after either change. |
| Included AI: *Google is busy right now (HTTP 503)*, *… reached Google's rate limit or quota (HTTP 429)* or similar | The provider refused or failed the request. People see only the status; the provider's own message (which can name the key's project or quotas) is in the `ai` function's logs: `gcloud logging read 'resource.labels.service_name="ai" AND textPayload:"upstream error"' --project <project-id> --limit 20`. For 429s, check the key's quota and spending limit with the provider. |
| Your account isn't treated as an admin | `ADMIN_EMAILS` isn't set or doesn't match your Google email; set it and redeploy the functions. |
| Domain stuck in *needs setup* | Ensure there are no extra `A`/`AAAA`/`CNAME` records for the name and the records are grey-cloud (DNS-only). Compare with `terraform output firebase_dns_requirements`. |
| Site is up but not in search results | `web/public/robots.txt` disallows all crawlers. Change it if you want the site indexed. |

## Costs and limits

- Firebase Hosting: free tier covers 10 GB storage and 360 MB/day transfer.
- Cloud Functions: `lookup` and `api` run with `maxInstances: 5` and 256 MiB; Hosting's CDN caches
  lookup results for a day. `ai` runs with up to 10 instances of 512 MiB for up to 5 minutes per
  request, since guides take a minute or two. `scanWorker` (background scans) runs with up to 10
  instances of 512 MiB, 20 scans each, for up to 9 minutes. Free tier covers 2M invocations/month.
- Firestore: each scan writes one or two documents for its timings (a daily counter, plus the
  rate-limit counter), and each piece of feedback two. Each included-AI request writes four documents and each signed-in visit one; each
  saved guide writes two or three (the guide and its daily save counters), and so does each shared
  guide someone opens for the first time (a small entry in their history). A background scan writes
  its job about five times (created, started, each step, finished) and is read every 2 seconds while
  the page follows it, and every 10 seconds by the menu badge while one is running. The free tier covers
  20,000 writes and 50,000 reads a day (about 5,000 included-AI requests).
- Saved guides: about 5–20 KB each, kept 30 days, then deleted by Firestore's TTL policy. Guests
  together can save at most `GUEST_GUIDES_PER_DAY` guides a day (2,000 by default; change it with
  `gh variable set GUEST_GUIDES_PER_DAY --body "500"` and a new release), and each person or browser
  at most 100, which bounds storage to a few GB even if someone abuses it.
- A budget alert emails the billing account admins at 50 %, 90 % and 100 % of
  `budget_amount_usd`. It warns; it does not stop spending.
- With their own key, AI calls are paid by each parent. **Included-AI calls are paid by the site's
  key.** Set a spending limit on that key with the provider; the per-person daily limit and the
  admin page's cost estimates help, but the budget alert above may not cover the provider's bill.
- Each person (not admins) can spend at most $0.50 a day and $5 a month of included AI by default,
  estimated from the prices on the admin page's *Settings* tab. **A request for a model with no
  price there counts as $0.05**, whatever it really cost, and the tab warns when one of the
  configured models has none: add its price so the limits match. Change the limits on the same tab. Prices saved before
  an update keep their old values: *Restore default prices* and *Save* pick up the new built-in ones.
