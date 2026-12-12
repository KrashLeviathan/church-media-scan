# Media Scan for Parents

Snap a photo of a book, movie, TV show, video game or album cover and get a short guide for parents:
what's in it, a suggested age, and how its themes line up with a Christian worldview. Then share
the guide with a spouse or friend in one tap.

- **Bring your own AI:** works with Anthropic (Claude), OpenAI or Google (Gemini) using the parent's own API key.
- **No accounts, no database:** nothing a parent scans is stored by this app.
- **Easy sharing:** the whole guide is packed into the share link itself.
- **Built on Firebase:** Hosting for the app and a Cloud Function for public catalog lookups. Every
  local test runs against the Firebase emulators.

## How it works

```
 Phone browser ─────────────── photo + key ──────────────▶ AI provider (Claude / GPT / Gemini)
     │   ▲                                                   (called directly from the browser)
     │   └──────────── structured JSON (identify, then guide) ◀┘
     │
     ├── GET /api/lookup?q=title ──▶ Firebase Hosting ──▶ Cloud Function `lookup`
     │                                                      └▶ Open Library + Google Books
     │
     └── Share link: https://<site>/r#1.<compressed guide>   (the # part never reaches a server)
```

1. **Identify:** the photo is downscaled and re-encoded in the browser, which also strips EXIF and GPS
   data. It is then sent with the parent's key straight to their chosen AI provider, which returns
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
5. **Share:** the guide is compressed (deflate plus base64url) into the URL *fragment*. Parents can use
   the native share sheet, copy the link, copy the whole guide as plain text, or send an email. Whoever opens
   the link sees the guide without a key or an AI call.

Every guide also links to **Common Sense Media** and **Plugged In** (Focus on the Family) so parents
can read an independent review. Neither site offers a public API, so the app links to them rather
than scraping them.

## Privacy & security model

| Concern | What the app does |
|---|---|
| API keys | Kept in memory by default. They are saved to `localStorage` only if the parent ticks "Remember my key on this device", and "Forget saved keys" clears them. Keys are sent only to the provider's API, never to our origin. The e2e tests check this on every request. |
| Photos | Re-encoded on the device, which strips metadata, and sent only to the AI provider. They are never uploaded to Firebase. |
| Server data | No database and no logging of queries. The only server code is a stateless catalog proxy whose responses depend only on the title. |
| Shared guides | Stored nowhere. The guide lives in the link's `#fragment`, which browsers never send to servers. Decoding is size-limited (including against decompression bombs) and validated with zod, and the result is rendered as plain text. |
| Provider retention | OpenAI calls send `store: false`. Each provider's own data policy still applies to the key's account. |
| Browser hardening | Strict CSP: `script-src 'self'`, no `unsafe-inline`, and `connect-src` limited to the three AI APIs. Also `Referrer-Policy: no-referrer`, `frame-ancestors 'none'`, HSTS, `nosniff` and a locked-down `Permissions-Policy`. See `firebase.json`. |
| Prompt injection | Text on a cover or in catalog data is labelled as untrusted data in the prompts, and all AI output must match a strict JSON schema before it is used. |
| Abuse of the function | GET only, input validated, `maxInstances: 5`, 15 s timeout, and CDN caching of results. For production, consider adding [App Check](https://firebase.google.com/docs/app-check). |

> Because people use their own keys, suggest they set a low monthly spending limit on the key.

## Project layout

```
firebase.json              Hosting (headers, CSP, rewrites), Functions, emulator ports
web/                       Vite + React + TypeScript single-page app
  src/lib/providers/       Anthropic (official SDK), OpenAI (Responses API), Gemini adapters (lazy-loaded)
  src/lib/schema.ts        zod schemas for the identification and the guide, plus the portable JSON Schema
  src/lib/prompts.ts       System prompts (the Christian-worldview rubric lives here)
  src/lib/share.ts         Link encoding/decoding and the plain-text summary
  src/lib/image.ts         Client-side resize and EXIF stripping
functions/                 Cloud Functions (2nd gen, Node 22)
  src/lookup.ts            /api/lookup handler (pure and unit-tested)
  src/providers/           Open Library, Google Books
  test/                    Integration tests that run against the emulators
e2e/                       Playwright tests against the Hosting + Functions emulators
scripts/                   Emulator test runner, mock catalog server, bootstrap and release scripts
infra/terraform/           GCP project setup, Firebase Hosting domains, Cloudflare DNS, CI deploy identity
docs/DEPLOYMENT.md         First-time setup, releases, rollbacks and troubleshooting
.github/workflows/         ci.yml (tests on every push/PR) and deploy.yml (deploys v* tags)
```

## Getting started

Requirements: Node 22+.

```bash
npm install
npm run dev        # Functions emulator + Vite dev server → http://localhost:5173
```

Open the app, pick a provider, paste an API key and scan something. Gemini is the default provider.
Settings has two models per provider: a cheap one for identifying covers (it must accept images) and a
stronger one for researching and writing guides (it must support the provider's web search tool). For
Gemini the lists are filled from the models your key can use. The defaults are:

| Provider | Identify | Research and review |
|---|---|---|
| Gemini | `gemini-3.5-flash-lite` | `gemini-3.8-flash` |
| Anthropic | `claude-haiku-5-5` | `claude-opus-5-5` |
| OpenAI | `gpt-5.5-mini` | `gpt-5.5` |

To skip pasting a key during local development, copy `web/.env.example` to
`web/.env.development.local` (git-ignored) and fill in `VITE_GEMINI_API_KEY` (or the others). Vite reads
that file only for `npm run dev`, and the app uses it only in dev mode, so it never ends up in a
production build.

To try the production build with the real Hosting headers and CSP:

```bash
npm run serve      # builds, then serves via the Hosting emulator → http://127.0.0.1:5002
```

The emulators use the `demo-church-media-scan` [demo project](https://firebase.google.com/docs/emulator-suite/connect_and_prototype#choose_a_firebase_project),
so you don't need a Firebase account or any credentials to develop or test.

## Testing

```bash
npm run test:unit       # web + functions unit tests (Vitest)
npm run test:emulators  # builds, starts the Functions + Hosting emulators, then runs:
                        #   - functions/test/*: the deployed-shape function, via the Hosting rewrite
                        #   - e2e/*: Playwright through the real built app, for all three providers
npm test                # both
```

The emulator suite starts a small **mock catalog server** (`scripts/mock-catalog.mjs`) and points the
function at it with environment variables, so tests are deterministic and never call Open Library or
Google Books. The AI providers are faked at the browser network layer, so **no real keys are used**.
The e2e tests also check that:

- the API key never appears in any request to our own origin,
- the CSP doesn't block the app, Anthropic's SDK included,
- the key isn't persisted unless the parent opts in, and
- a shared link renders on a fresh browser with no key and no AI calls.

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
  add its API host to `connect-src` in `firebase.json`.
- **Rubric changes:** edit `web/src/lib/prompts.ts`. If you change the guide's fields, update
  `web/src/lib/schema.ts`. Shared links carry a version prefix (`1.`), so bump `VERSION` in
  `share.ts` when old links would no longer validate.

## Limitations

- The AI can misidentify media or get details wrong. The app asks the parent to confirm the match,
  shows a confidence level, and tells parents to verify against a trusted review.
- Catalog grounding currently covers books only. Other media rely on the model's own knowledge.
- Very long guides make long links. Typical guides compress to about 2 KB.
