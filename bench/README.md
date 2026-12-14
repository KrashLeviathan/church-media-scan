# Model benchmark

Measures how well each Gemini model does the app's three jobs (speed, cost and accuracy), against
independently researched answers for 131 books, movies, TV shows, games and albums. Use it to
choose the included AI's models, and as data for a speed/cost/quality slider.

It runs the app's own code (`web/src/lib/scan.ts`, prompts and evidence rules), so it measures what
parents get. It doesn't test reading covers from photos: every scan starts from the title a parent
would type.

## The three modes

| Mode | What runs | Model under test |
|---|---|---|
| `full` | identify → (parent confirms) → research with web search → write the guide (`analyzeMedia`) | researches and writes the guide |
| `quick-search` | fast mode in one grounded request (`quickCheck`, no decisions model) | does everything |
| `quick-decisions` | fast mode on Gemini: identify, then Gemini Decision 1 answers (`quickCheck` with a decisions model) | identifies the title |

Models and their list prices are in `models.json`. Each model runs in the modes listed there by
default (the Decisions mode only with a few cheap identify models, since the answers come from
Decision 1 either way).

## Layout

```
bench/
  models.json               models under test, prices, the identify and decisions models
  corpus/works.json         the 131 works, with the query a parent would type, audience and popularity
  corpus/GROUND_TRUTH.md    how the reference answers were researched, and their format
  corpus/RESEARCH_PROMPT.md prompt for agents that research missing works
  PILOT_2026-12-13.md       the first run's results, and models to try next
  corpus/ground-truth/      one researched reference answer per work
  src/run.ts                runs the benchmark (resumable)          npm run bench
  src/judge.ts              AI judge for full guides' prose            npm run bench:judge
  src/report.ts             scores, charts and the report              npm run bench:report
  src/validate.ts           checks the ground truth                    npm run bench:validate
  src/score.ts              scoring rules (unit-tested in score.test.ts)
  results/<run>/            results.jsonl, judge.jsonl, report/ (git-ignored)
```

## Run a benchmark on chosen models (start here)

Read this section top to bottom if you're picking this up cold. `PILOT_2026-12-13.md` has the first
run's results and suggests which models to try next.

**1. Set up.** From the repository root run `npm ci` (it installs `tsx` and the web app the benchmark
imports). The Gemini key comes from `GEMINI_API_KEY`, or else `VITE_GEMINI_API_KEY` in
`web/.env.development.local` or `web/.env`. The scripts never print or save it, and neither should you.

**2. Pick the models.** Each `--models` id must have an entry in `bench/models.json`:

```json
{
  "id": "gemini-3.8-flash",
  "label": "3.8 Flash",
  "family": "3.8",
  "modes": ["full", "quick-search", "quick-decisions"],
  "price": { "input": 1.5, "output": 7.5, "cachedInput": 0.15, "perSearch": 0.014 },
  "priceNote": "optional: shown in the report, e.g. when a price is assumed"
}
```

- `id` is the Gemini API model name. `label` is what the report shows.
- `modes` are the modes the model runs in by default (see the table above). `quick-decisions` mostly
  measures Gemini Decision 1, which answers the questions; the model only identifies the title. So
  one or two cheap models in that mode are enough.
- `price` is list price in USD per 1M tokens, plus USD per search query (Gemini 3 and later). Take it
  from https://aistudio.google.com/docs/pricing and update the `$comment` date when you do.
- Leave the other entries in place: `--models` picks the ones to run.
- `identifyModel` (used before every full guide, as in the app) and `decisionModel` sit at the top
  of the file. Change them only to match the app.

**3. Check the models answer.** A new or renamed model can return 404 (Google has retired
models for new users). Try each on one work first. This costs about $0.20 a model:

```bash
npm run bench -- --run smoke --works book-hunger-games --models gemini-3.8-flash,gemini-4-carbon
```

Every line should say `ok`. An `error` line gives the cause: "doesn't recognise that model name" means
the id is wrong or the model is retired for new users. Delete `bench/results/smoke` afterwards.

**4. Plan the run and its cost.** Use a new `--run` name for each benchmark. The report compares
configurations only on works they all answered, so mixing new models into an old run's folder
shrinks the comparison to the old run's works. To compare with an earlier model, list it in
`--models` again.

```bash
npm run bench:validate                      # ground truth OK? which works are missing?
npm run bench -- --run 2027-01-models --models gemini-3.8-flash,gemini-4-carbon,gemini-3-flash-preview --dry-run
```

The dry run prints the plan, an estimate in dollars and web searches, and the time. It makes no
requests. As a guide, one model in all three modes costs about $0.17 and 8 searches per work. So
4 models × 119 works is about $80 and 3,900 searches, or about three days at the default quota.

**5. Run it.** Add `--max-cost` as a safety stop. Running in the background with a log is easiest:

```bash
npm run bench -- --run 2027-01-models --models gemini-3.8-flash,gemini-4-carbon,gemini-3-flash-preview --max-cost 100 > bench/results/2027-01-models.log 2>&1
```

- Each finished scan prints one line (`ok` or `error`, time, cost, searches).
- **Re-running the same command resumes:** finished items are skipped. Add `--retry-errors` to try
  failed ones again.
- **Quota.** Gemini 3 and later allow 1,500 grounded searches a day per project by default; a full
  guide uses about 7. When the daily quota runs out, the runner discards the affected item, stops
  scheduling work that needs search, and says so. Run the same command the next day to carry on.
  Per-minute rate limits are waited out, and that waiting isn't counted in the measured time. A
  higher search quota (Google Cloud console) shortens a big run.

**6. Judge (optional) and report.**

```bash
npm run bench:judge -- --run 2027-01-models      # about $0.01 per full guide, with 3.1 Pro
npm run bench:report -- --run 2027-01-models
```

The report goes to `bench/results/<run>/report/`. `index.html` has the charts and slider;
`REPORT.md`, `summary.json` and `scores.csv` hold the same numbers as text. Rebuild the report
whenever results change; it's free and makes no API calls.

**7. View the report.** It's one self-contained HTML file, so open it in a browser:

```bash
open bench/results/2027-01-models/report/index.html
```

Or serve the folder, then visit http://localhost:8000. From another device on the same network, use
this computer's address instead of localhost:

```bash
python3 -m http.server 8000 --directory bench/results/2027-01-models/report
```

### Options

| Option | Meaning |
|---|---|
| `--run <name>` | results folder under `bench/results/` (default `main`) |
| `--models a,b` | only these models (ids from `models.json`), each in its default modes |
| `--modes full,quick-search` | only these modes; every chosen model runs in them, whatever its defaults |
| `--works id,id` / `--types book,game` / `--sample N` | limit the works (`--sample` keeps the mix of media types) |
| `--reps N` | repeat each item N times, to measure run-to-run variation |
| `--concurrency N` (8) / `--per-model N` (3) | parallel scans overall and per model |
| `--max-cost USD` / `--max-searches N` | stop scheduling past this spend or search count |
| `--retry-errors` | run failed items again |
| `--include-unverified` | also run works with no ground truth yet (they aren't scored) |
| `--dry-run` | print the plan and estimate only |

`bench:judge` takes `--run`, `--judge-model` (default `gemini-3.1-pro-preview`) and `--concurrency`
(6). `bench:report` takes `--run`.

### Known issues (as of 2026-12-13)

- **Quick check with search rarely searches.** The app asks Gemini for JSON output and Google
  Search together. Most Gemini models then skip the search, and the app downgrades their answers
  to "Not sure". Until the app is fixed, `quick-search` results understate those models.
- **3 Flash (preview)** occasionally cuts off a full guide (`truncated`); it counts as a failure.
- **Ground truth** covers 119 of 131 works. `npm run bench:validate` lists the rest, and
  `corpus/RESEARCH_PROMPT.md` is the prompt for research agents to finish them. Works without ground
  truth are skipped, so finishing them only adds works to later runs.

## Scoring

Each answer is compared with the ground truth, which lists every answer a careful reviewer could
defend (see `corpus/GROUND_TRUTH.md`).

- **Yes/no questions:** right = 1, "Not sure" = ½, a false alarm = 0, a wrong "no" = 0 and a
  **critical miss**. For a "borderline" truth, yes or "Not sure" = 1 and no = ½.
- **How much (none to significant):** in the defensible range = 1, one level out = ⅔, two = ⅓.
  "Not verified" = ½. Two or more levels too low (e.g. "none" for moderate content) is a
  critical miss; one level is a close call.
- **Age:** in the range = 1, minus ⅕ per year outside. Three or more years too young is critical.
- **Critical rate** counts only the seven core answers, so modes are compared on the same questions
  (a quick check's nudity and self-harm answers still show in its per-question heatmap).
- **Core accuracy (0-100)** uses the seven answers every mode gives (the LGBTQ question, the five
  how-much questions, age; LGBTQ and age count double), so modes can be compared on one scale.
  Full guides answer the LGBTQ question through their "Sexuality & gender identity" level. Failed
  scans count as 0.
- **Mode score** covers everything a mode answers: all four yes/no questions and identification
  for quick checks, all eight categories for full guides.
- **Judge** (optional): a Gemini model checks each full guide against the ground truth's key facts
  and lists contradicted claims. It's a Gemini model judging Gemini models, so weigh small gaps lightly.

Configurations are compared on the same works (those every configuration has answered). The report
has quality-against-cost and quality-against-speed charts with the Pareto frontier, accuracy by
question, media type, popularity and audience, the hardest works, and an interactive slider that
picks the best configuration for a chosen balance of quality against cost and speed.

## Adding works or models

- **A work:** add it to `corpus/works.json`, research it following `corpus/GROUND_TRUTH.md` (an
  agent can use `corpus/RESEARCH_PROMPT.md`), save it to `corpus/ground-truth/<id>.json`, then
  `npm run bench:validate`.
- **A model:** add it to `models.json` (step 2 above), then run with `--models <id>`. In an existing
  run folder, results for the configurations already there are reused.
