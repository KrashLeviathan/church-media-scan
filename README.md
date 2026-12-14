# Media Scan for Parents

Snap a photo of a book, movie, TV show, video game or album cover and get a short guide for parents:
what's in it, a suggested age, and how its themes line up with a Christian worldview. Then share
the guide with a spouse or friend in one tap.

- **Bring your own AI:** works with Anthropic (Claude), OpenAI or Google (Gemini) using the parent's own API key.
  No account needed.
- **Or sign in for the included AI:** people an admin has approved sign in with Google and scan with
  the site's own key, so they don't need one. Admins manage who has access and see usage and
  estimated costs on `/admin`.
- **Fast mode** (a switch on the scan page): one step from photo to a dashboard of quick answers
  (LGBTQ characters? nudity? how much violence, language, ...), with no confirm step. It's quicker
  and cheaper, but less accurate than a full guide, and says so. One tap turns it into a full guide.
- **Photos are never stored.** Finished guides are saved for 30 days so their owner can find them
  again on `/history` and share them by a short link, then deleted.
- **Private history, easy sharing:** only the person who made a guide can list or delete it (their
  Google account, or for guests a random key kept in their browser). Anyone they send a guide's
  short link to can open that one guide until it expires, and it's added to their own history so
  they can find it again.
- **Built on Firebase:** Hosting, Authentication, Firestore and Cloud Functions. Every local test runs
  against the Firebase emulators.

## How it works

```
 Phone browser ─────────────── photo + key ──────────────▶ AI provider (Claude / GPT / Gemini)
     │   ▲                                                   (called directly from the browser)
     │   └──────────── structured JSON (identify, then guide) ◀┘
     │
     ├── GET /api/lookup?q=title ──▶ Firebase Hosting ──▶ Cloud Function `lookup`
     │                                                      └▶ Open Library + Google Books
     │
     ├── POST /api/guides ──▶ Cloud Function `api` ──▶ Firestore guides/{key}  (30-day TTL)
     │     Share link: https://<site>/r/<key>     History: /history  (owner only)
     │     (if saving fails: https://<site>/r#1.<compressed guide>, which never reaches a server)
     │
     └── Signed in with access (included AI), instead of the parent's own key:
           photo + prompts + Firebase ID token ──▶ Cloud Function `ai` ──▶ AI provider
                                                     checks the account, adds the site's key,
                                                     records token counts and estimated cost
```

**Two ways to use the AI.** With their own key, a parent's browser talks to the provider directly
and our servers never see the request. With the **included AI**, the browser sends the same requests
to the `ai` function instead, with the person's Firebase ID token in place of a key. The function
only forwards the app's own request shapes (the configured models, the provider's web search tool,
capped token limits), refuses anyone who isn't signed in with Google and approved, applies a daily
request limit and spending limits, adds the key from Secret Manager, and records token counts and an estimated cost for
the admin page. Guides can take longer than the 60 s Firebase Hosting allows a rewrite, so in
production the browser calls the function's own URL (CORS is limited to the site's origins).

**Accounts.** Sign-in is Google only (Firebase Authentication). The first sign-in creates a member
record in Firestore without access; an admin turns access on at `/admin`. Admins are the emails in
the `ADMIN_EMAILS` deploy setting (never committed to this repository) and always have access.

1. **Identify:** the photo is downscaled (to 1024 px on its longest side) and re-encoded as a new JPEG
   in the browser, which also strips EXIF and GPS data and anything else hidden in the original file. It is then sent with the parent's key straight to their chosen AI provider, which returns
   the title, creator and media type as JSON.
2. **Confirm:** the parent checks or corrects the match. For books, the `lookup` Cloud Function fetches
   public metadata (cover, description, subjects and a maturity flag) to ground the analysis.
3. **Research:** using the review model and the provider's web search, the AI runs targeted searches
   for the title (a parents guide, LGBTQ characters, sex and nudity, violence and suicide, language,
   substances, spiritual content) on sources suited to the media type, such as the IMDb Parents Guide,
   Kids-in-Mind, Plugged In and Common Sense Media. For TV it covers every season. It returns notes
   that name a source for each finding, and the app keeps the list of pages it read.
   To keep this quick, related topics share a search (at most 6) and the notes are kept brief.
   Only this step runs at medium reasoning effort; identifying the cover and writing the guide from
   the notes run at low effort.
4. **Review:** a second call turns the notes into a structured guide covering content levels in 8
   categories (each naming its source), positives and concerns through a Protestant Christian lens
   with Scripture references, discussion questions and a bottom line. The app then enforces evidence
   rules: in the sensitive categories, "none" without a named source becomes "Not verified";
   confidence is capped at "medium" while any of those is unverified, and is "low" when no web search
   happened. The guide lists the pages the AI read.
   The review instructions can be edited on the unlinked `/prompt` page and are saved in
   `localStorage`. The app always appends its fixed instructions (the categories, the evidence rules
   and the prompt-injection guard).
5. **Save and share:** the finished guide is saved for 30 days under a random 16-character key, which
   makes a short link (`/r/<key>`). Parents can use the native share sheet, copy the link, copy the
   whole guide as plain text, or send an email. Whoever opens the link sees the guide without a key or
   an AI call. If saving fails, the app falls back to packing the whole guide into the link's
   *fragment* (deflate plus base64url), as it did before; those links still work.
6. **History:** `/history` lists the guides you saved in the last 30 days, with links to open, copy or
   delete them. See "Saved guides" below.

### Fast mode

With the **Fast mode** switch on (it is remembered in this browser), steps 1 to 4 become one step
with no confirm screen. Instead of writing a guide, fast mode answers fixed questions: four yes/no
questions (LGBTQ characters or relationships, nudity, suicide or self-harm, mocking God or faith) and
five how-much questions (violence and gore, sex and romance, language, drugs and alcohol, occult and
magic), plus a suggested age, a one-line Christian-lens note and a bottom line.

- **With Anthropic or OpenAI** (and as Gemini's fallback) it is one request. The **identify model**
  (the cheap, fast one: Flash-Lite, Haiku or GPT mini by default) gets the photo or typed title, the
  provider's web search (at most 3 searches; Gemini has no cap to set), low reasoning effort, and a
  fixed JSON schema (`QuickDraft` in `web/src/lib/schema.ts`). It identifies the work, runs a quick
  search, and answers each question with a one-line note and its source. The full guide's evidence
  rules apply: a "no" or "none" without a named source from a real search becomes "Not sure" or
  "Not verified", a quick check is never rated high confidence, and it is low when nothing was
  searched. If the provider refuses the search (no quota, or a model that can't search and answer in
  JSON at once), it answers from the model's knowledge and says so.
- **With Gemini** it uses Google's [Decisions API](https://aistudio.google.com/docs/decisions-api)
  (`gemini-decision-1`, `POST /v1beta/decisions`), which answers yes/no, choice and scale questions
  with probabilities and bills input tokens only. That model writes no text and can't search, so the
  identify model reads the cover first, and Decision 1 then gets the identified title as text (never
  the photo) and answers the questions plus an age and a Christian-worldview scale
  (`decisionQuestions` in `web/src/lib/prompts.ts`). The app turns the probabilities into the
  dashboard (`decisionsToQuickReport` in `web/src/lib/scan.ts`): "Yes" from 60% likely, "No" only at
  10% or less, "None" only at 90% or more, otherwise "Not sure" or "Not verified"; the age covers 75%
  of the probability, so it errs older. Each tile shows its likelihood, the check is always low
  confidence, and it says the answers come from the model's own knowledge. If the decisions model
  fails for any reason but a bad key or no network (not available to the key, a refusal, an odd
  answer), fast mode quietly falls back to the search check above.
- If the AI can't tell what the photo shows, the parent is asked for a clearer photo or the title.
- The result is a dashboard, labelled as a quick check that is less accurate than a full guide. It is
  saved and shared like a guide (history marks it "Quick check"), and **Get the full guide** opens
  the usual confirm step with the title filled in.

The review instructions on `/prompt` apply to full guides only. For the included AI, the proxy allows
the identify model with web search, and, when the provider is Gemini, the decisions model
(`MANAGED_AI_DECISION_MODEL`, default `gemini-decision-1`) on the decisions endpoint only, with text
input only (no media or URLs) and at most 20 questions. Its usage is counted from
`total_input_tokens` and priced at $0.10 per million input tokens by default (editable on `/admin`).
A quick check counts as one request, or two with Gemini's Decisions API. Admins can switch the
decisions model off under **Settings** on `/admin` ("Answer fast mode with gemini-decision-1", on by
default): the sign-in session then offers no decisions model, so fast mode searches with the identify
model, and the proxy refuses decisions requests from pages opened before the change, which fall back
on their own.

## Saved guides

| Question | Answer |
|---|---|
| What is saved | The guide itself (the same JSON a share link carries: report, model, time), its title, creator, type and year for the list, whether it's a quick check, and who owns it. Never the photo, the typed search, the research notes or any key. |
| How long | 30 days from saving. After that the API refuses it, and Firestore's TTL policy on `expiresAt` deletes it, usually within a day (`infra/terraform/accounts.tf`). Owners can delete sooner. |
| Who owns it | Signed in: the Google account (`user:<email>`), so the history follows them to any device. Guest: the browser. It keeps a random 256-bit key in `localStorage` (`cms.guestKey.v1`) and sends it as `X-Guest-Key`; the server stores only its SHA-256. Clearing site data loses the guest's list, though the links keep working until they expire. |
| Who can see the list | Only the owner. `GET /api/guides` lists the caller's own history and nothing else, and has no way to search or browse anyone else's. |
| Guides shared with you | Opening someone else's `/r/<key>` link adds it to your history (`POST /api/guides/<key>/keep`), marked "Shared with you", so you can find it again. That entry (`guideRefs` in Firestore) is a pointer plus the title for the list; it expires with the guide and disappears if the guide's owner deletes it. Removing it from your list leaves the guide alone. Opening your own guide adds nothing. |
| Who can open a guide | Anyone with its link. The key is 96 random bits, so a guide can't be found by guessing: having the link means the owner (or someone they shared it with) passed it on. This is deliberate: it is how sharing works without accounts. |
| Signing in later | Guides a browser saved or opened as a guest move into the account the first time that person opens `/history` signed in (`POST /api/guides/claim`, which needs both the sign-in and the guest key). |
| Abuse limits | Guides must have the guide's shape and be under 100 KB. Each account or guest browser can save 100 a day, and all guests together `GUEST_GUIDES_PER_DAY` (2,000 by default). When a limit is hit, the app shares the long self-contained link instead. Shared guides added to histories: 300 a day per account or browser, 5 × `GUEST_GUIDES_PER_DAY` for all guests together; past that the guide still opens but isn't listed. |

Why a key, not "owner only": a hard owner-only rule would mean a spouse needs to sign in, and be
granted access, to read a guide sent to them. Keeping the list private and the individual guide
open to its link holder keeps sharing one tap, while nothing is discoverable.

Every guide also links to **Common Sense Media** and **Plugged In** (Focus on the Family) so parents
can read an independent review. Neither site offers a public API, so the app links to them rather
than scraping them.

## Privacy & security model

| Concern | What the app does |
|---|---|
| API keys | Kept in memory by default. They are saved to `localStorage` only if the parent ticks "Remember my key on this device", and "Forget saved keys" clears them. Keys are sent only to the provider's API, never to our origin. The e2e tests check this on every request. The included AI's key lives in Secret Manager and is never sent to browsers. |
| Photos | Re-encoded on the device, which strips metadata. With their own key, sent only to the AI provider. With the included AI, they pass through the `ai` function on the way to the provider; it neither stores nor logs request or response content (only the provider's error message when it refuses or fails a request, which browsers get in a generic form because it can name the key's project or quotas). |
| Server data | The app itself writes no query or guide content to its logs, but Cloud Run's request logs record each request's URL for 30 days, visible to anyone with log access on the project: that includes book lookups (`/api/lookup?q=<title and author>`) and the keys of guides people open (`/api/guides/<key>`), which are enough to open those guides. They are kept on purpose, for debugging. Firestore keeps, per signed-in person, their Google name, email and photo URL, sign-in times, whether they have access and usage counts; per included-AI request, the time, email, model, token counts and estimated cost; and each saved guide for 30 days (see "Saved guides"). Browsers can't read or write Firestore at all (`firestore.rules` denies everything); only the functions can. |
| Accounts | Google sign-in only, with a verified email. The functions check the Firebase ID token on every request, and admin pages are checked server-side against `ADMIN_EMAILS`. So the menu button can show the avatar while a saved sign-in is restored, the browser keeps the signed-in person's initial and Google photo URL in `localStorage` (`cms.accountHint.v1`), removed on sign-out. |
| Shared guides | Saved for 30 days under a random key; the short link opens that one guide only, and the owner's history is visible only to them (see "Saved guides"). Fallback links keep the guide in the `#fragment`, which browsers never send to servers. Either way the guide is size-limited (including against decompression bombs), validated with zod in the browser, and rendered as plain text. |
| Provider retention | OpenAI calls send `store: false`. Each provider's own data policy still applies to the key's account. |
| Browser hardening | Strict CSP: `script-src 'self'` (plus Google's sign-in script), no `unsafe-inline`, and `connect-src` limited to the three AI APIs, Firebase Authentication and the `ai` function. Also `Referrer-Policy: no-referrer`, `frame-ancestors 'none'`, HSTS, `nosniff` and a locked-down `Permissions-Policy`. See `firebase.json`. |
| Prompt injection | Text on a cover or in catalog data is labelled as untrusted data in the prompts, and all AI output must match a strict JSON schema before it is used. |
| Abuse of the functions | `lookup`: GET only, input validated, `maxInstances: 5`, 15 s timeout, and CDN caching of results. `ai`: approved accounts only, a per-person daily request limit (60 by default) and spending limits ($0.50 a day and $5 a month of estimated cost by default, from the prices on `/admin`; a request for a model with no price counts as $0.05), all editable on `/admin`, only the configured models and tools, only the request fields and settings the app itself sends (so no other service tier, stored prompts, cached context, higher reasoning effort or output limits), capped output and search counts, size limits (by default one inline JPEG, PNG or WebP photo of up to 1,500 KB and 4,096 KB per request, editable on `/admin`; images by URL, files and documents are refused), and `maxInstances: 10`. For production, consider adding [App Check](https://firebase.google.com/docs/app-check). |

> Set a monthly spending limit on the included AI's key with its provider. People using their own
> keys should do the same.

## Project layout

```
firebase.json              Hosting (headers, CSP, rewrites), Functions, Firestore rules, emulator ports
firestore.rules            Denies all browser access; only the functions use Firestore
web/                       Vite + React + TypeScript single-page app
  src/lib/providers/       Anthropic (official SDK), OpenAI (Responses API), Gemini adapters (lazy-loaded)
  src/lib/schema.ts        zod schemas for the identification and the guide, plus the portable JSON Schema
  src/lib/prompts.ts       System prompts (the Christian-worldview rubric lives here)
  src/lib/share.ts         Fallback (self-contained) links and the plain-text summary
  src/lib/saved.ts         Saved guides: short links, history, the guest key
  src/components/HistoryPage.tsx  /history: your saved guides
  src/components/QuickReportView.tsx  Fast mode's quick-check dashboard
  src/lib/image.ts         Client-side resize and EXIF stripping
  src/lib/account.ts       Google sign-in (Firebase Auth, lazy-loaded) and the signed-in session
  src/lib/managed.ts       Sends the provider SDKs' requests to the `ai` function in included-AI mode
  src/components/AdminPage.tsx  /admin: people and access, usage and costs, limits and prices
functions/                 Cloud Functions (2nd gen, Node 22)
  src/lookup.ts            /api/lookup handler (pure and unit-tested)
  src/aiProxy.ts           `ai`: the included-AI proxy (auth, access, limits, allowed requests, usage)
  src/api.ts               `api`: /api/session and the admin API
  src/guides.ts            /api/guides: save, open, list, delete and claim saved guides
  src/store.ts             Members, settings and usage (in-memory for tests, Firestore in firestoreStore.ts)
  src/usage.ts             Token counts from each provider's response, and cost estimates
  src/providers/           Open Library, Google Books
  test/                    Integration tests that run against the emulators
e2e/                       Playwright tests against the Hosting + Functions emulators
scripts/                   Emulator test runner, mock catalog and AI servers, bootstrap and release scripts
bench/                     Model benchmark: the app's pipelines across Gemini models against researched
                           ground truth for 131 works, with a report (see bench/README.md; uses a real key)
infra/terraform/           GCP project setup, Firebase Hosting domains, Cloudflare DNS, CI deploy identity
docs/DEPLOYMENT.md         First-time setup, releases, rollbacks and troubleshooting
.github/workflows/         ci.yml (tests on every push/PR) and deploy.yml (deploys v* tags)
.github/dependabot.yml     Weekly updates for the actions and both npm lockfiles
```

## Getting started

Requirements: Node 22+.

```bash
npm install
npm run dev        # Functions, Auth and Firestore emulators + Vite dev server → http://localhost:5173
```

`npm install` also installs `functions/`, which is its own npm package with its own
`package-lock.json`: deploys upload that lockfile, so production runs exactly the versions the tests
ran. Add a function dependency with `npm install <package> --prefix functions`.

The Firestore emulator needs Java 11 or newer.

Open the app, pick a provider, paste an API key and scan something. Gemini is the default provider.
Settings has two models per provider: a cheap one for identifying covers (it must accept images) and a
stronger one for researching and writing guides (it must support the provider's web search tool). For
Gemini the lists are filled from the models your key can use. The defaults are:

| Provider | Identify | Research and review |
|---|---|---|
| Gemini | `gemini-3.5-flash-lite` | `gemini-3.8-flash` |
| Anthropic | `claude-haiku-5-5` | `claude-opus-5-5` |
| OpenAI | `gpt-5.4-mini` | `gpt-5.5` |

To skip pasting a key during local development, copy `web/.env.example` to
`web/.env.development.local` (git-ignored) and fill in `VITE_GEMINI_API_KEY` (or the others). Vite reads
that file only for `npm run dev`, and the app uses it only in dev mode, so it never ends up in a
production build.

To try the production build with the real Hosting headers and CSP:

```bash
npm run serve      # builds, then serves via the Hosting emulator → http://127.0.0.1:5002
```

**Accounts locally.** On `localhost` and `127.0.0.1` the app signs in through the Auth emulator, which
lets you make up any Google account. `admin@example.com` is the admin (set in
`functions/.env.demo-church-media-scan`). To try the included AI, put a real key and its provider in
`functions/.env.local` (git-ignored):

```bash
MANAGED_AI_API_KEY=...
MANAGED_AI_PROVIDER=gemini     # or anthropic, openai
```

If emulator sign-in hangs in Chrome, its Local Network Access checks are blocking the Auth emulator's
helper frame (it loads inside a Google-hosted frame). For local testing, start Chrome with
`--disable-features=LocalNetworkAccessChecks` (the e2e tests do this) or use another browser.
Production sign-in doesn't use the emulator and isn't affected.

The emulators use the `demo-church-media-scan` [demo project](https://firebase.google.com/docs/emulator-suite/connect_and_prototype#choose_a_firebase_project),
so you don't need a Firebase account or any credentials to develop or test.

## Testing

```bash
npm run test:unit       # web + functions unit tests (Vitest)
npm run test:emulators  # builds, starts the Functions, Hosting, Auth and Firestore emulators, then runs:
                        #   - functions/test/*: the deployed-shape functions, via the Hosting rewrites,
                        #     and firestore.rules (no browser, signed in or not, reads or writes anything)
                        #   - e2e/*: Playwright through the real built app, for all three providers,
                        #     plus sign-in, admin access, included-AI scans and usage; then the
                        #     included-AI scan again with Anthropic and with OpenAI as the site's provider
                        #     (E2E_AI_PROVIDERS=anthropic picks which; "" skips them)
npm test                # both
npm run lint            # ESLint (eslint.config.mjs): TypeScript, React hooks, risky patterns in the functions
npm run check:bundle    # after a build: fails if anything shaped like an API key is in web/dist
```

CI also runs `npm audit --omit=dev --audit-level=high` for the root (web app) and `functions/`
lockfiles, so a known high or critical vulnerability in a shipped dependency fails the build, and
the deploy job runs `check:bundle` on the bundle it is about to ship. Workflows pin each action to a
commit SHA, with the version in a comment; Dependabot keeps those and the npm dependencies current.

The emulator suite starts a small **mock catalog server** (`scripts/mock-catalog.mjs`) and points the
function at it with environment variables, so tests are deterministic and never call Open Library or
Google Books. The AI providers are faked at the browser network layer, and the included-AI proxy
forwards to a **mock AI server** (`scripts/mock-ai.mjs`), so **no real keys are used**. Sign-in uses
the Auth emulator. The e2e tests also check that:

- the API key never appears in any request to our own origin,
- the CSP doesn't block the app, Anthropic's SDK included,
- the key isn't persisted unless the parent opts in, and
- a shared link renders on a fresh browser with no key and no AI calls,
- a guest's history is visible only on their own browser, opening a shared link adds the guide to
  the opener's history, removing it there leaves it for its owner, deleting a guide breaks its link
  and takes it out of every history, and guides saved before signing in move into the account,
- a signed-in person without access is told to ask an admin and can still use their own key, and
- once an admin grants access, scans go only to the `ai` function, and the admin sees the usage.
  As in production, the app is built to call the function at its own URL (cross-origin, with
  CORS), and the scan runs once per provider, so each provider's requests, the Anthropic SDK's
  headers and preflights, and each provider's web search results pass through the proxy.

The first e2e run may need `npx playwright install chromium`. If Chromium is already installed
somewhere else, set `CHROMIUM_PATH=/path/to/chromium`.

## Deploying

Production is https://churchmediascan.com: Firebase Hosting and Cloud Functions on GCP, with DNS
in Cloudflare, all set up by Terraform in `infra/terraform/`. GitHub Actions deploys each release
using keyless Workload Identity Federation.

After the one-time setup in **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)**, releasing is:

```bash
npm run release -- patch   # bumps the version, tags vX.Y.Z, pushes; CI tests and deploys it
```

## Extending

- **Movies, TV and games metadata:** add a provider next to `functions/src/providers/googleBooks.ts`,
  for example TMDB or IGDB. Keep its key server-side with `defineSecret()` and put local values in
  `functions/.secret.local` for the emulator.
- **Another AI provider:** add an adapter in `web/src/lib/providers/`, register it in `index.ts`, and
  add its API host to `connect-src` in `firebase.json`. For the included AI, also teach
  `functions/src/aiProxy.ts` (allowed requests and fields) and `functions/src/usage.ts` (token counts)
  about it, and add it to `web/src/lib/proxyContract.test.ts`, which runs the app's real requests
  through the proxy's checks.
- **More privileges:** access is one switch per person (`allowed` on the member record). Further
  features for approved people can check the same flag from `/api/session`.
- **Rubric changes:** edit `web/src/lib/prompts.ts`. If you change the guide's fields, update
  `web/src/lib/schema.ts`. Shared links carry a version prefix (`1.`), so bump `VERSION` in
  `share.ts` when old links would no longer validate.

## Limitations

- Fast mode skips the confirm step and searches less, so it misidentifies and misses more than a
  full guide. Its dashboard says so and offers the full guide. With Gemini it uses the Decisions
  API, which can't search, so its answers are only the model's own likelihoods and are often "Not
  sure" for lesser-known titles.
- The AI can misidentify media or get details wrong. The app asks the parent to confirm the match,
  shows a confidence level, and tells parents to verify against a trusted review.
- Catalog grounding currently covers books only. Other media rely on the model's own knowledge.
- Saved guides last 30 days; after that their links stop working. Fallback links (used only when
  saving fails) carry the whole guide and never expire, but are long: about 2 KB.
