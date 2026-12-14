/**
 * Runs works through the app's pipelines across Gemini models and appends one JSON line per
 * result to bench/results/<run>/results.jsonl. Re-running the same command resumes: finished
 * items are skipped, and items cut short by a daily quota are tried again.
 *
 *   npm run bench -- --dry-run                       # plan and cost estimate, no requests
 *   npm run bench -- --run pilot --sample 12          # 12 works, every model and mode
 *   npm run bench -- --models gemini-3.8-flash --modes full --works book-hunger-games
 *
 * See bench/README.md for every option.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { geminiKey, loadConfig, loadGroundTruth, loadWorks, RESULTS_DIR } from "./config";
import { runPipeline } from "./pipelines";
import { MODES, type Mode, type ResultRecord, type Work } from "./types";

const { values: args } = parseArgs({
  options: {
    run: { type: "string", default: "main" },
    models: { type: "string" },
    modes: { type: "string" },
    works: { type: "string" },
    types: { type: "string" },
    sample: { type: "string" },
    reps: { type: "string", default: "1" },
    concurrency: { type: "string", default: "8" },
    "per-model": { type: "string", default: "3" },
    "max-cost": { type: "string" },
    "max-searches": { type: "string" },
    "retry-errors": { type: "boolean", default: false },
    "include-unverified": { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
  },
});

const config = loadConfig();
const truth = loadGroundTruth();
const list = (s: string | undefined) => (s ? s.split(",").map((x) => x.trim()).filter(Boolean) : null);

// Which works: with ground truth only (nothing to score otherwise), optionally filtered and sampled.
let works: Work[] = loadWorks().filter((w) => args["include-unverified"] || truth.has(w.id));
const onlyWorks = list(args.works);
if (onlyWorks) works = works.filter((w) => onlyWorks.includes(w.id));
const onlyTypes = list(args.types);
if (onlyTypes) works = works.filter((w) => onlyTypes.includes(w.mediaType));
if (args.sample) works = stratifiedSample(works, Number(args.sample));

// Which (mode, model) pairs.
const onlyModels = list(args.models);
const onlyModes = list(args.modes) as Mode[] | null;
for (const m of onlyModes ?? []) if (!MODES.includes(m)) throw new Error(`Unknown mode ${m}; use ${MODES.join(", ")}.`);
const pairs: { mode: Mode; model: string }[] = [];
for (const mode of MODES) {
  for (const spec of config.models) {
    if (onlyModels && !onlyModels.includes(spec.id)) continue;
    // An explicit --modes list runs every chosen model in those modes; otherwise each model's defaults.
    if (onlyModes ? !onlyModes.includes(mode) : !spec.modes.includes(mode)) continue;
    pairs.push({ mode, model: spec.id });
  }
}
for (const m of onlyModels ?? []) if (!config.models.some((s) => s.id === m)) throw new Error(`${m} isn't in bench/models.json.`);

const runDir = join(RESULTS_DIR, args.run!);
const resultsPath = join(runDir, "results.jsonl");
const key = (r: { mode: string; model: string; workId: string; rep: number }) => `${r.mode}|${r.model}|${r.workId}|${r.rep}`;
const previous = readResults(resultsPath);
const done = new Set(previous.filter((r) => r.status === "ok" || (r.status === "error" && !args["retry-errors"])).map(key));

// Interleave by work, so a run that stops early still covers every model on the same works.
const reps = Number(args.reps);
const todo: { mode: Mode; model: string; work: Work; rep: number }[] = [];
for (let rep = 0; rep < reps; rep++) {
  for (const work of works) for (const p of pairs) if (!done.has(key({ ...p, workId: work.id, rep }))) todo.push({ ...p, work, rep });
}

const est = estimate(todo, previous);
console.log(
  `Run "${args.run}": ${works.length} works x ${pairs.length} mode/model pairs x ${reps} rep(s); ${todo.length} to do (${done.size} already done).\n` +
    `Estimated: $${est.cost.toFixed(2)} at list price, ${Math.round(est.searches)} web searches, ~${Math.round(est.hours * 10) / 10} h at this concurrency.` +
    (est.searches > 1500 ? `\nNote: Gemini 3+ grounding allows 1,500 searches a day per project by default; the run stops when that's used up and resumes on the next run.` : ""),
);
if (args["dry-run"] || todo.length === 0) process.exit(0);

mkdirSync(runDir, { recursive: true });
writeFileSync(join(runDir, "run.json"), JSON.stringify({ updatedAt: new Date().toISOString(), args, works: works.map((w) => w.id), pairs }, null, 2));

const apiKey = geminiKey();
const maxCost = args["max-cost"] ? Number(args["max-cost"]) : Infinity;
const maxSearches = args["max-searches"] ? Number(args["max-searches"]) : Infinity;
const perModel = Number(args["per-model"]);
const inFlight = new Map<string, number>();
const blocked = new Set<string>(); // models (or "search") whose daily quota ran out
let spent = 0;
let searches = 0;
let finished = 0;
let stopReason = "";

function blockedFor(item: (typeof todo)[number]): boolean {
  if (blocked.has(item.model)) return true;
  return item.mode !== "quick-decisions" && blocked.has("search");
}

async function worker() {
  while (!stopReason) {
    const i = todo.findIndex((t) => !blockedFor(t) && (inFlight.get(t.model) ?? 0) < perModel);
    if (i < 0) {
      if (todo.length === 0 || todo.every(blockedFor)) return;
      await new Promise((r) => setTimeout(r, 250));
      continue;
    }
    const item = todo.splice(i, 1)[0]!;
    inFlight.set(item.model, (inFlight.get(item.model) ?? 0) + 1);
    const r = await runPipeline(config, apiKey, item.mode, item.model, item.work, item.rep);
    inFlight.set(item.model, inFlight.get(item.model)! - 1);
    appendFileSync(resultsPath, `${JSON.stringify(r)}\n`);
    spent += r.costUsd;
    searches += r.searches;
    finished++;
    console.log(
      `[${finished}] ${r.mode.padEnd(15)} ${r.model.padEnd(22)} ${r.workId.padEnd(34)} ${r.status.padEnd(5)} ${(r.latencyMs / 1000).toFixed(1).padStart(6)}s $${r.costUsd.toFixed(4)} ${r.searches} srch` +
        (r.error ? `  ${r.error.kind}: ${r.error.message.slice(0, 120)}` : "") +
        (r.fellBack ? "  (fell back to search)" : ""),
    );
    if (r.status === "quota") {
      const scope = r.error!.message.includes("(search)") ? "search" : item.model;
      if (!blocked.has(scope)) console.log(`Daily quota used up for ${scope}; skipping its remaining items until the next run.`);
      blocked.add(scope);
    }
    if (spent >= maxCost) stopReason = `spent $${spent.toFixed(2)} (--max-cost ${maxCost})`;
    if (searches >= maxSearches) stopReason = `ran ${searches} searches (--max-searches ${maxSearches})`;
  }
}

await Promise.all(Array.from({ length: Number(args.concurrency) }, worker));
console.log(
  `\nFinished ${finished} item(s) this run: $${spent.toFixed(2)}, ${searches} searches.` +
    (stopReason ? ` Stopped early: ${stopReason}.` : "") +
    (todo.length ? ` ${todo.length} left; run the same command again to resume.` : "") +
    `\nResults: ${resultsPath}\nReport: npm run bench:report -- --run ${args.run}`,
);

function readResults(path: string): ResultRecord[] {
  if (!existsSync(path)) return [];
  const out: ResultRecord[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) if (line.trim()) out.push(JSON.parse(line) as ResultRecord);
  return out;
}

/** A deterministic sample that keeps the corpus's mix of media types. */
function stratifiedSample(all: Work[], n: number): Work[] {
  const hash = (s: string) => [...s].reduce((h, c) => (Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0), 2166136261);
  const byType = new Map<string, Work[]>();
  for (const w of [...all].sort((a, b) => hash(a.id) - hash(b.id))) byType.set(w.mediaType, [...(byType.get(w.mediaType) ?? []), w]);
  const out: Work[] = [];
  while (out.length < Math.min(n, all.length)) {
    for (const group of byType.values()) {
      const next = group.shift();
      if (next && out.length < n) out.push(next);
    }
  }
  return out;
}

/** Cost, searches and time to expect, from earlier results where there are some, else rough defaults. */
function estimate(items: typeof todo, prior: ResultRecord[]) {
  // Per-scan averages across all models in the 2026-12-13 pilot, used until this run has its own results.
  const defaults: Record<Mode, { cost: number; searches: number; ms: number }> = {
    full: { cost: 0.15, searches: 7.5, ms: 40_000 },
    "quick-search": { cost: 0.025, searches: 1, ms: 10_000 },
    "quick-decisions": { cost: 0.0005, searches: 0, ms: 2_000 },
  };
  let cost = 0;
  let searchCount = 0;
  let ms = 0;
  for (const it of items) {
    const seen = prior.filter((r) => r.status === "ok" && r.mode === it.mode && r.model === it.model);
    const mean = (f: (r: ResultRecord) => number) => seen.reduce((s, r) => s + f(r), 0) / seen.length;
    const d = seen.length ? { cost: mean((r) => r.costUsd), searches: mean((r) => r.searches), ms: mean((r) => r.latencyMs) } : defaults[it.mode];
    cost += d.cost;
    searchCount += d.searches;
    ms += d.ms;
  }
  return { cost, searches: searchCount, hours: ms / Number(args.concurrency) / 3_600_000 };
}
