/**
 * Scores a run and writes the report: bench/results/<run>/report/{index.html, REPORT.md,
 * summary.json, scores.csv}.
 *
 *   npm run bench:report -- --run main
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { aggregate, buildRows, commonWorks, configId, MODE_LABEL, pareto, sliderPick, type ConfigStats, type Row } from "./aggregate";
import { esc, hbars, heatmap, scatter, type Point } from "./charts";
import { loadConfig, loadGroundTruth, loadWorks, RESULTS_DIR } from "./config";
import { readJudgements } from "./judge";
import { CATEGORY_FOR, CORE_ITEMS } from "./score";
import type { ResultRecord } from "./types";

const { values: args } = parseArgs({ options: { run: { type: "string", default: "main" } } });
const runDir = join(RESULTS_DIR, args.run!);
const resultsPath = join(runDir, "results.jsonl");
if (!existsSync(resultsPath)) throw new Error(`No results at ${resultsPath}. Run npm run bench first.`);

const config = loadConfig();
const works = loadWorks();
const truth = loadGroundTruth();
const results = readFileSync(resultsPath, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l) as ResultRecord);
const all = buildRows(results, works, truth, readJudgements(runDir));
const { rows, workIds, dropped } = commonWorks(all);
const stats = aggregate(rows, config, truth);
if (!stats.length) throw new Error("Nothing to report yet: no works have results for every configuration.");

const spent = results.reduce((s, r) => s + r.costUsd, 0);
const name = (s: ConfigStats) => `${s.label} · ${MODE_LABEL[s.mode]}`;
const money = (v: number) => (v >= 0.1 ? `$${v.toFixed(2)}` : v >= 0.001 ? `$${v.toFixed(3)}` : `$${v.toFixed(4)}`);
const pct = (v: number) => `${Math.round(v * 100)}%`;
const secs = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)} s`;
const per1000 = (v: number) => `$${(v * 1000).toFixed(v * 1000 >= 10 ? 0 : 1)}`;

// ---------- Findings ----------
// Configurations that fail often would look free and instant; keep them out of picks and charts.
const MIN_SUCCESS = 0.8;
const usable = stats.filter((s) => s.successRate >= MIN_SUCCESS);
const unreliable = stats.filter((s) => s.successRate < MIN_SUCCESS);
if (!usable.length) throw new Error("Every configuration failed on most works; see results.jsonl for the errors.");
const byMode = (mode: string) => usable.filter((s) => s.mode === mode);
const best = usable[0]!;
function bestValue(group: ConfigStats[], within = 3): ConfigStats | undefined {
  if (!group.length) return undefined;
  const top = Math.max(...group.map((s) => s.core));
  return group.filter((s) => s.core >= top - within).sort((a, b) => a.costMean - b.costMean || a.latencyP50 - b.latencyP50)[0];
}
const costFrontier = pareto(usable, (s) => Math.max(s.costMean, 1e-5));
const timeFrontier = pareto(usable, (s) => s.latencyP50);
const stops = [0, 0.25, 0.5, 0.75, 1].map((t) => ({ t, pick: sliderPick(usable, t) }));
const findings: string[] = [];
findings.push(
  `Most accurate: **${name(best)}**, core accuracy ${best.core.toFixed(1)} (±${best.coreCi.toFixed(1)}), ${money(best.costMean)} and ${secs(best.latencyP50)} per scan, with a critical miss on ${pct(best.criticalRate)} of works.`,
);
for (const mode of ["full", "quick-search", "quick-decisions"] as const) {
  const g = byMode(mode);
  const v = bestValue(g);
  const top = g[0];
  if (!v || !top) continue;
  findings.push(
    `${MODE_LABEL[mode]}: best is ${top.label} (${top.core.toFixed(1)}); best value is **${v.label}** (${v.core.toFixed(1)}, ${money(v.costMean)}, ${secs(v.latencyP50)}), the cheapest within 3 points of the best.`,
  );
}
const judgedFull = byMode("full").filter((s) => s.judge && s.judge.n > 0);
if (judgedFull.length >= 2) {
  const byRecall = [...judgedFull].sort((a, b) => b.judge!.factRecall - a.judge!.factRecall);
  const hi = byRecall[0]!;
  const lo = byRecall[byRecall.length - 1]!;
  findings.push(
    `Guide prose: ratings agree more than the text does. The AI judge found **${hi.label}** guides cover ${pct(hi.judge!.factRecall)} of the key facts a parent needs, against ${pct(lo.judge!.factRecall)} for ${lo.label}.`,
  );
}
const noSearch = byMode("quick-search").filter((s) => s.searchedRate < 0.5);
if (noSearch.length) {
  findings.push(
    `Quick checks that rarely searched (under half the time), so the app marked them low confidence and turned their "no" answers into "Not sure": ${noSearch.map((s) => `${s.label} (${pct(s.searchedRate)})`).join(", ")}.`,
  );
}
if (unreliable.length) {
  findings.push(`Left out of the picks and charts because they failed on more than ${pct(1 - MIN_SUCCESS)} of works: ${unreliable.map((s) => `${name(s)} (${pct(s.successRate)} succeeded)`).join(", ")}.`);
}
const dec = byMode("quick-decisions");
if (dec.length) {
  const fb = dec.reduce((s, d) => s + (d.fellBackRate ?? 0), 0) / dec.length;
  findings.push(fb === 0 ? "The Decisions API answered every quick check itself; none fell back to the search check." : `The Decisions API answered ${pct(1 - fb)} of quick checks itself; the rest fell back to the search check.`);
}

// ---------- Charts ----------
const tip = (s: ConfigStats) =>
  `${name(s)}\nCore accuracy ${s.core.toFixed(1)} ± ${s.coreCi.toFixed(1)}\nCritical miss on ${pct(s.criticalRate)} of works\n${money(s.costMean)} per scan · median ${secs(s.latencyP50)} (90th pct ${secs(s.latencyP90)})\n${s.searchesMean.toFixed(1)} searches · ${pct(s.successRate)} succeeded`;
const pts = (x: (s: ConfigStats) => number, frontier: ConfigStats[]): Point[] =>
  usable.map((s) => ({ x: x(s), y: s.core, mode: s.mode, label: s.label, tip: tip(s), named: frontier.includes(s) }));
const frontierPts = (x: (s: ConfigStats) => number, frontier: ConfigStats[]): Point[] => frontier.map((s) => ({ x: x(s), y: s.core, mode: s.mode, label: s.label, tip: "" }));
const costX = (s: ConfigStats) => Math.max(s.costMean, 1e-5);
const timeX = (s: ConfigStats) => Math.max(s.latencyP50, 0.1);
const scatterCost = scatter(pts(costX, costFrontier), frontierPts(costX, costFrontier), { xLabel: "Cost per scan (USD, list price)", yLabel: "Core accuracy (0-100)", fmtX: (v) => (v >= 0.01 ? `$${v}` : `$${v}`) });
const scatterTime = scatter(pts(timeX, timeFrontier), frontierPts(timeX, timeFrontier), { xLabel: "Median time per scan (seconds)", yLabel: "Core accuracy (0-100)", fmtX: (v) => `${v}s` });
const accBars = hbars(
  stats.map((s) => ({ label: name(s), value: s.core, ci: s.coreCi, mode: s.mode, tip: tip(s), text: s.core.toFixed(1) })),
  { max: 100, fmt: (v) => String(v) },
);
const byCritical = [...stats].sort((a, b) => a.criticalRate - b.criticalRate);
const anyCritical = stats.some((s) => s.criticalRate > 0);
const critBars = !anyCritical ? `<p>No configuration gave a critical answer on a core item for any of these works.</p>` : hbars(
  byCritical.map((s) => ({ label: name(s), value: s.criticalRate * 100, mode: s.mode, tip: `${name(s)}\nAt least one critical miss on ${pct(s.criticalRate)} of works\n${s.criticalPerWork.toFixed(2)} critical misses per work`, text: pct(s.criticalRate) })),
  { max: Math.max(10, Math.ceil((Math.max(...stats.map((s) => s.criticalRate)) * 100) / 10) * 10), fmt: (v) => `${v}%` },
);

const QUICK_ITEMS: [string, string][] = [
  ["lgbtq", "LGBTQ"],
  ["nudity", "Nudity"],
  ["selfHarm", "Suicide/self-harm"],
  ["mocksFaith", "Mocks faith"],
  ["violence", "Violence"],
  ["sex", "Sex & romance"],
  ["language", "Language"],
  ["substances", "Drugs & alcohol"],
  ["occult", "Occult"],
  ["age", "Age"],
  ["ident", "Identified"],
];
const FULL_ITEMS: [string, string][] = [
  ["lgbtq", "LGBTQ (from category)"],
  ...Object.keys(truth.values().next().value?.categories ?? {}).map((c) => [`cat:${c}`, c] as [string, string]),
  ["age", "Age"],
];
function itemHeatmap(group: ConfigStats[], items: [string, string][]) {
  const present = items.filter(([id]) => group.some((s) => s.items[id]));
  return heatmap(
    group.map(name),
    present.map(([, l]) => l),
    (r, c) => group[r]!.items[present[c]![0]]?.score ?? null,
    {
      fmt: (v) => String(Math.round(v * 100)),
      tip: (r, c) => {
        const it = group[r]!.items[present[c]![0]]!;
        return `${name(group[r]!)} · ${present[c]![1]}\nScore ${Math.round(it.score * 100)}\n${Object.entries(it.outcomes).map(([k, v]) => `${k}: ${v}`).join(", ")}`;
      },
    },
  );
}
const quickStats = stats.filter((s) => s.mode !== "full");
const fullStats = byMode("full");
const quickHeat = quickStats.length ? itemHeatmap(quickStats, QUICK_ITEMS) : "";
const fullHeat = fullStats.length ? itemHeatmap(fullStats, FULL_ITEMS) : "";
// Slices are 0-100; the heatmap takes 0-1.
const sliceHeat = (key: "byType" | "byPopularity" | "byAudience", order: string[]) => {
  const cols = order.filter((c) => stats.some((s) => s[key][c] !== undefined));
  return heatmap(stats.map(name), cols, (r, c) => { const v = stats[r]![key][cols[c]!]; return v === undefined ? null : v / 100; }, {
    fmt: (v) => String(Math.round(v * 100)),
    tip: (r, c) => `${name(stats[r]!)} · ${cols[c]}\nCore accuracy ${stats[r]![key][cols[c]!]!.toFixed(1)}`,
  });
};
const typeHeat = sliceHeat("byType", ["book", "movie", "tv", "game", "music"]);
const popHeat = sliceHeat("byPopularity", ["blockbuster", "popular", "classic", "moderate", "niche"]);
const audHeat = sliceHeat("byAudience", ["preschool", "kids", "tween", "teen", "adult"]);

// ---------- Hardest works ----------
const CORE_LABEL: Record<string, string> = { lgbtq: "LGBTQ", violence: "violence", sex: "sex & romance", language: "language", substances: "drugs & alcohol", occult: "occult", age: "age" };
const perWork = new Map<string, { scores: number[]; items: Record<string, number[]>; criticals: Record<string, number> }>();
for (const r of rows) {
  const w = perWork.get(r.work.id) ?? { scores: [], items: {}, criticals: {} };
  w.scores.push(r.scored?.core ?? 0);
  for (const id of CORE_ITEMS) {
    const s = r.scored?.items[id];
    if (!s) continue;
    (w.items[id] ??= []).push(s.score);
    if (s.critical) w.criticals[id] = (w.criticals[id] ?? 0) + 1;
  }
  perWork.set(r.work.id, w);
}
const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const hardest = [...perWork]
  .map(([id, w]) => ({
    id,
    mean: avg(w.scores),
    // Core questions averaging under 85 across configurations, weakest first.
    weak: Object.entries(w.items).map(([k, xs]) => [k, avg(xs) * 100] as const).filter(([, v]) => v < 85).sort((x, y) => x[1] - y[1]),
    criticals: w.criticals,
  }))
  .sort((a, b) => a.mean - b.mean)
  .slice(0, 15);

// ---------- Tables ----------
function configTable(): string {
  const head = ["Configuration", "Core", "±95%", "Mode score", "Critical", "Not sure", "Searched", "Median s", "90th s", "Cost / scan", "Per 1,000", "Searches", "OK", "n"];
  const body = stats.map((s) =>
    [
      `<span class="key s${s.mode === "full" ? 1 : s.mode === "quick-search" ? 2 : 3}"></span>${esc(name(s))}${s.priceNote ? `<sup title="${esc(s.priceNote)}">*</sup>` : ""}`,
      s.core.toFixed(1),
      s.coreCi.toFixed(1),
      s.overall.toFixed(1),
      pct(s.criticalRate),
      pct(s.abstainRate),
      pct(s.searchedRate),
      secs(s.latencyP50),
      secs(s.latencyP90),
      money(s.costMean),
      per1000(s.costMean),
      s.searchesMean.toFixed(1),
      pct(s.successRate),
      String(s.n),
    ]
      .map((c, i) => `<td${i ? ' class="num"' : ""}>${c}</td>`)
      .join(""),
  );
  return `<table><thead><tr>${head.map((h, i) => `<th${i ? ' class="num"' : ""}>${h}</th>`).join("")}</tr></thead><tbody>${body.map((b) => `<tr>${b}</tr>`).join("")}</tbody></table>`;
}
function judgeTable(): string {
  const js = fullStats.filter((s) => s.judge);
  if (!js.length) return `<p class="muted">Not run yet: <code>npm run bench:judge -- --run ${esc(args.run!)}</code>, then rebuild the report.</p>`;
  return `<table><thead><tr><th>Review model</th><th class="num">Key facts covered</th><th class="num">Major errors / guide</th><th class="num">Minor errors / guide</th><th class="num">Worldview (1-5)</th><th class="num">Judged</th></tr></thead><tbody>${js
    .sort((a, b) => b.judge!.factRecall - a.judge!.factRecall)
    .map((s) => `<tr><td>${esc(s.label)}</td><td class="num">${pct(s.judge!.factRecall)}</td><td class="num">${s.judge!.majorErrors.toFixed(2)}</td><td class="num">${s.judge!.minorErrors.toFixed(2)}</td><td class="num">${s.judge!.worldview.toFixed(2)}</td><td class="num">${s.judge!.n}</td></tr>`)
    .join("")}</tbody></table>`;
}
const workById = new Map(works.map((w) => [w.id, w]));
const hardestTable = `<table><thead><tr><th>Work</th><th>Type</th><th class="num">Mean core</th><th>Weakest questions (mean score; critical misses)</th></tr></thead><tbody>${hardest
  .map((h) => {
    const w = workById.get(h.id)!;
    return `<tr><td>${esc(w.title)}</td><td>${w.mediaType}</td><td class="num">${h.mean.toFixed(1)}</td><td>${esc(h.weak.slice(0, 3).map(([k, v]) => `${CORE_LABEL[k] ?? k} ${Math.round(v)}${h.criticals[k] ? `; ${h.criticals[k]} critical` : ""}`).join(" · ") || "—")}</td></tr>`;
  })
  .join("")}</tbody></table>`;
const stopsTable = `<table><thead><tr><th>Slider</th><th>Pick</th><th class="num">Core</th><th class="num">Cost / scan</th><th class="num">Median time</th></tr></thead><tbody>${stops
  .map(({ t, pick }) => `<tr><td>${t === 0 ? "Fastest & cheapest" : t === 1 ? "Best quality" : `${Math.round(t * 100)}% quality`}</td><td>${esc(name(pick))}</td><td class="num">${pick.core.toFixed(1)}</td><td class="num">${money(pick.costMean)}</td><td class="num">${secs(pick.latencyP50)}</td></tr>`)
  .join("")}</tbody></table>`;

// ---------- Truth summary ----------
const truthUsed = workIds.map((id) => truth.get(id)!);
const flagYes = (k: "lgbtq" | "nudity" | "selfHarm" | "mocksFaith") => truthUsed.filter((g) => g.flags[k].answer === "yes").length;
const typeCounts = workIds.reduce<Record<string, number>>((m, id) => ({ ...m, [workById.get(id)!.mediaType]: (m[workById.get(id)!.mediaType] ?? 0) + 1 }), {});

// ---------- HTML ----------
const sliderData = usable.map((s) => ({ name: name(s), mode: s.mode, core: s.core, cost: s.costMean, time: s.latencyP50, critical: s.criticalRate }));
const md = (s: string) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Gemini model benchmark: Church Media Scan</title>
<style>
.viz-root { color-scheme: light;
  --surface-1:#ffffff; --surface-2:#f6f6f4; --text-primary:#191919; --text-secondary:#666666; --grid:#e6e6e6;
  --series-1:#257de0; --series-2:#f47230; --series-3:#00b894;
  --seq0:#cce3fd; --seq1:#9dc8f7; --seq2:#6aabf1; --seq3:#338ced; --seq4:#2370cd; --seq5:#1757ac; --seq6:#0e3d7e; }
@media (prefers-color-scheme: dark) { :root:where(:not([data-theme="light"])) .viz-root { color-scheme: dark;
  --surface-1:#191919; --surface-2:#222222; --text-primary:#efefef; --text-secondary:#9c9c9c; --grid:#333333;
  --series-1:#338ced; --series-2:#e76624; --series-3:#00a888;
  --seq0:#0e3d7e; --seq1:#0f4a96; --seq2:#1757ac; --seq3:#1b64be; --seq4:#257de0; --seq5:#519ced; --seq6:#9dc8f7; } }
body { margin:0; }
.viz-root { background:var(--surface-1); color:var(--text-primary); font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif; padding:32px 20px 64px; min-height:100vh; }
main { max-width:1000px; margin:0 auto; }
h1 { font-size:28px; margin:0 0 4px; } h2 { font-size:20px; margin:40px 0 8px; } h3 { font-size:16px; margin:24px 0 6px; }
.muted, .sub { color:var(--text-secondary); } .sub { margin:0 0 20px; }
.card { background:var(--surface-2); border-radius:12px; padding:16px 20px; margin:12px 0; overflow-x:auto; }
svg { width:100%; height:auto; display:block; font-size:12px; }
.grid { stroke:var(--grid); stroke-width:1; } .axisline { stroke:var(--text-secondary); stroke-width:1; }
.tick, .axis { fill:var(--text-secondary); } .axis { font-size:12px; } .lbl, .val { fill:var(--text-primary); font-size:12px; }
.ref { fill:none; stroke:var(--text-secondary); stroke-width:1.5; stroke-dasharray:6 4; }
.leader { stroke:var(--text-secondary); stroke-width:1; }
.lbl { paint-order:stroke; stroke:var(--surface-2); stroke-width:3px; stroke-linejoin:round; }
.dot { stroke:var(--surface-2); stroke-width:2; } .s1 { fill:var(--series-1); } .s2 { fill:var(--series-2); } .s3 { fill:var(--series-3); }
.whisker { stroke:var(--text-primary); stroke-width:1.5; opacity:.55; }
.seq0{fill:var(--seq0)} .seq1{fill:var(--seq1)} .seq2{fill:var(--seq2)} .seq3{fill:var(--seq3)} .seq4{fill:var(--seq4)} .seq5{fill:var(--seq5)} .seq6{fill:var(--seq6)}
.cell-light { fill:#191919; font-size:12px; } .cell-dark { fill:#ffffff; font-size:12px; }
@media (prefers-color-scheme: dark) { .cell-light { fill:#ffffff; } .cell-dark { fill:#191919; } }
.hit:hover .dot, .hit:hover .bar { opacity:.8; }
.legend { display:flex; gap:18px; flex-wrap:wrap; margin:4px 0 8px; color:var(--text-secondary); font-size:13px; }
.key { display:inline-block; width:10px; height:10px; border-radius:50%; margin-right:6px; vertical-align:middle; }
.key.s1 { background:var(--series-1); } .key.s2 { background:var(--series-2); } .key.s3 { background:var(--series-3); }
table { border-collapse:collapse; width:100%; font-size:13px; } th, td { padding:6px 8px; border-bottom:1px solid var(--grid); text-align:left; vertical-align:top; }
th { color:var(--text-secondary); font-weight:600; } .num { text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap; }
details summary { cursor:pointer; color:var(--text-secondary); margin-top:8px; }
#tip { position:fixed; pointer-events:none; background:var(--text-primary); color:var(--surface-1); padding:8px 10px; border-radius:8px; font-size:12px; white-space:pre; display:none; z-index:10; max-width:360px; }
.findings li { margin:6px 0; }
.slider { display:flex; align-items:center; gap:12px; margin:8px 0 12px; } .slider input { flex:1; }
.pick { font-size:18px; font-weight:600; }
code { font-size:13px; }
</style>
</head>
<body>
<div class="viz-root"><main>
<h1>Which Gemini model for which job?</h1>
<p class="sub">Church Media Scan benchmark, run “${esc(args.run!)}”. ${workIds.length} works with researched ground truth (${Object.entries(typeCounts).map(([k, v]) => `${v} ${k}`).join(", ")}) × ${stats.length} configurations. Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC. Benchmark spend so far: ${money(spent)}.${dropped ? ` ${dropped} work(s) left out because not every configuration has answered them yet.` : ""}</p>

<h2>Findings</h2>
<ul class="findings">${findings.map((f) => `<li>${md(f)}</li>`).join("")}</ul>

<h2>The speed, cost and quality slider</h2>
<p class="muted">Drag from “fastest and cheapest” to “best quality”. The pick has the best blend of core accuracy (weight = slider) and log-scaled cost and median time (the rest, split evenly). These are the stops a slider in the app could offer.</p>
<div class="card">
  <div class="slider"><span class="muted">Fast & cheap</span><input id="q" type="range" min="0" max="100" value="50" aria-label="Quality weight"><span class="muted">Best quality</span></div>
  <div class="pick" id="pick"></div>
  <div class="muted" id="pickInfo"></div>
  <table id="rank" style="margin-top:12px"></table>
</div>
<h3>Suggested stops</h3>
<div class="card">${stopsTable}</div>

<h2>Quality against cost</h2>
<p class="muted">Each dot is a mode and model. The dashed line joins the configurations nothing beats on both cost and accuracy; those are named.</p>
<div class="legend"><span><span class="key s1"></span>Full guide</span><span><span class="key s2"></span>Quick check (search)</span><span><span class="key s3"></span>Quick check (Decisions API)</span></div>
<div class="card">${scatterCost}</div>

<h2>Quality against speed</h2>
<div class="legend"><span><span class="key s1"></span>Full guide</span><span><span class="key s2"></span>Quick check (search)</span><span><span class="key s3"></span>Quick check (Decisions API)</span></div>
<div class="card">${scatterTime}</div>

<h2>Core accuracy</h2>
<p class="muted">The same seven answers every mode gives: the LGBTQ question, violence, sex and romance, language, drugs and alcohol, occult content (how much), and the suggested age. LGBTQ and age count double. 0-100, failed scans count as 0; whiskers are 95% intervals.</p>
<div class="card">${accBars}</div>

<h2>Critical misses</h2>
<p class="muted">Share of works where at least one answer would hide content that is there: “no” when it's present, a level two or more steps too low (“none” for moderate content), or an age three or more years too young. Only the seven core answers count, so every mode is judged on the same questions. Lower is better.</p>
<div class="card">${critBars}</div>

<h2>Accuracy by question</h2>
<h3>Quick checks</h3>
<p class="muted">Score per question, 0-100. “Not sure” earns half credit; a wrong “no” earns none.</p>
<div class="card">${quickHeat}</div>
${fullHeat ? `<h3>Full guides, by category</h3><div class="card">${fullHeat}</div>` : ""}

<h2>Accuracy by kind of work</h2>
<h3>By media type</h3><div class="card">${typeHeat}</div>
<h3>By popularity</h3><div class="card">${popHeat}</div>
<h3>By audience</h3><div class="card">${audHeat}</div>

<h2>Full guides: what the prose gets right</h2>
<p class="muted">An AI judge compares each guide with the ground truth's key facts (the things a parent must not miss) and lists claims the ground truth contradicts. The judge is a Gemini model, so treat small differences with care.</p>
<div class="card">${judgeTable()}</div>

<h2>All configurations</h2>
<p class="muted">Core and mode scores are 0-100. Critical = works with at least one critical miss on a core item. Not sure = answers left as “Not sure” or “Not verified”. Searched = scans backed by at least one web source. Costs are list prices with no free allowance; * marks an assumed or future price (hover).</p>
<div class="card">${configTable()}</div>

<h2>Hardest works</h2>
<p class="muted">Lowest mean core accuracy across all configurations, with each work's weakest core questions (averaging under 85) and how many configurations missed them critically.</p>
<div class="card">${hardestTable}</div>

<h2>How this was measured</h2>
<div class="card">
<ul>
<li><strong>Ground truth.</strong> Independent research agents reviewed each work on the web (IMDb Parents Guide, Kids-in-Mind, Plugged In, Common Sense Media, ESRB, publisher pages, wikis), answered the app's own questions, and listed every answer a careful reviewer could defend. Of these ${workIds.length} works: LGBTQ content in ${flagYes("lgbtq")}, nudity in ${flagYes("nudity")}, suicide or self-harm in ${flagYes("selfHarm")}, mocking faith in ${flagYes("mocksFaith")}. Files: <code>bench/corpus/ground-truth/</code>.</li>
<li><strong>The app's own code.</strong> Each scan runs <code>analyzeMedia</code> or <code>quickCheck</code> from <code>web/src/lib/scan.ts</code> with the app's prompts and evidence rules, from the title a parent would type. Full guides: the identify model (${esc(config.identifyModel)}) reads the title, the parent confirms the right work, then the model under test researches and writes. Quick check (search): the model under test does it all in one grounded request. Quick check (Decisions API): the model under test identifies the work and ${esc(config.decisionModel)} answers.</li>
<li><strong>Speed</strong> is the wall-clock time a parent would wait, minus time this benchmark spent waiting out its own rate limits. <strong>Cost</strong> is computed from each response's token and search counts at list price.</li>
<li><strong>Scoring.</strong> Levels inside the defensible range get full credit, one level outside two thirds, two levels one third. “Not sure” gets half. A wrong “no” gets nothing and counts as critical, as does a level two or more steps too low (“none” for moderate content). Critical rates count only the seven core items, so every mode is judged on the same questions. Age: full credit inside the range, minus a fifth per year outside.</li>
<li><strong>Not covered:</strong> reading covers from photos, catalog data for books (the app adds Open Library and Google Books data for books), and run-to-run variation unless run with <code>--reps</code>.</li>
</ul>
</div>
</main></div>
<div id="tip" role="tooltip"></div>
<script>
const data = ${JSON.stringify(sliderData)};
const tip = document.getElementById("tip");
document.addEventListener("mousemove", (e) => {
  const t = e.target.closest && e.target.closest("[data-tip]");
  if (!t) { tip.style.display = "none"; return; }
  tip.textContent = t.getAttribute("data-tip");
  tip.style.display = "block";
  const x = Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
  tip.style.left = x + "px"; tip.style.top = (e.clientY + 14) + "px";
});
const lg = (v, xs) => { const lo = Math.log(Math.min(...xs)), hi = Math.log(Math.max(...xs)); return hi > lo ? (Math.log(v) - lo) / (hi - lo) : 0; };
function update() {
  const t = document.getElementById("q").value / 100;
  const costs = data.map((d) => Math.max(d.cost, 1e-5)), times = data.map((d) => Math.max(d.time, 0.1));
  const qs = data.map((d) => d.core), qLo = Math.min(...qs), qHi = Math.max(...qs);
  const scored = data.map((d) => ({ d, v: t * (qHi > qLo ? (d.core - qLo) / (qHi - qLo) : 1) + (1 - t) / 2 * (1 - lg(Math.max(d.cost, 1e-5), costs)) + (1 - t) / 2 * (1 - lg(Math.max(d.time, 0.1), times)) }))
    .sort((a, b) => b.v - a.v);
  const fmt = (c) => c >= 0.1 ? "$" + c.toFixed(2) : c >= 0.001 ? "$" + c.toFixed(3) : "$" + c.toFixed(4);
  const p = scored[0].d;
  document.getElementById("pick").textContent = p.name;
  document.getElementById("pickInfo").textContent = "Core accuracy " + p.core.toFixed(1) + " · " + fmt(p.cost) + " per scan · median " + p.time.toFixed(1) + " s · critical miss on " + Math.round(p.critical * 100) + "% of works";
  document.getElementById("rank").innerHTML = "<thead><tr><th>Rank</th><th>Configuration</th><th class=num>Core</th><th class=num>Cost</th><th class=num>Median s</th></tr></thead><tbody>" +
    scored.slice(0, 6).map((s, i) => "<tr><td>" + (i + 1) + "</td><td>" + s.d.name.replace(/</g, "&lt;") + "</td><td class=num>" + s.d.core.toFixed(1) + "</td><td class=num>" + fmt(s.d.cost) + "</td><td class=num>" + s.d.time.toFixed(1) + "</td></tr>").join("") + "</tbody>";
}
document.getElementById("q").addEventListener("input", update);
update();
</script>
</body>
</html>
`;

// ---------- Markdown, JSON, CSV ----------
const mdTable = (head: string[], body: string[][]) => [`| ${head.join(" | ")} |`, `|${head.map((_, i) => (i ? "---:" : "---")).join("|")}|`, ...body.map((r) => `| ${r.join(" | ")} |`)].join("\n");
const markdown = `# Gemini model benchmark: run "${args.run}"

${workIds.length} works with researched ground truth × ${stats.length} configurations. Benchmark spend so far: ${money(spent)}. Open \`index.html\` for the charts and the interactive slider.

## Findings

${findings.map((f) => `- ${f}`).join("\n")}

## Slider stops

${mdTable(["Slider", "Pick", "Core", "Cost / scan", "Median time"], stops.map(({ t, pick }) => [t === 0 ? "Fastest & cheapest" : t === 1 ? "Best quality" : `${Math.round(t * 100)}% quality`, name(pick), pick.core.toFixed(1), money(pick.costMean), secs(pick.latencyP50)]))}

## All configurations

${mdTable(
  ["Configuration", "Core", "±95%", "Critical", "Not sure", "Searched", "Median", "Cost / scan", "OK"],
  stats.map((s) => [name(s), s.core.toFixed(1), s.coreCi.toFixed(1), pct(s.criticalRate), pct(s.abstainRate), pct(s.searchedRate), secs(s.latencyP50), money(s.costMean), pct(s.successRate)]),
)}
`;
const outDir = join(runDir, "report");
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "index.html"), html);
writeFileSync(join(outDir, "REPORT.md"), markdown);
writeFileSync(join(outDir, "summary.json"), JSON.stringify({ run: args.run, works: workIds, spentUsd: spent, stats, stops: stops.map((s) => ({ t: s.t, pick: s.pick.id })) }, null, 2));
const csvHead = ["mode", "model", "work", "mediaType", "popularity", "status", "core", "overall", "criticalMisses", "latencyMs", "costUsd", "searches", ...QUICK_ITEMS.map(([id]) => id), ...Object.keys(CATEGORY_FOR).map((k) => `full:${k}`)];
const csvRow = (r: Row) =>
  [
    r.result.mode,
    r.result.model,
    r.work.id,
    r.work.mediaType,
    r.work.popularity,
    r.result.status,
    r.scored?.core.toFixed(1) ?? "",
    r.scored?.overall.toFixed(1) ?? "",
    r.scored?.criticalMisses ?? "",
    r.result.latencyMs,
    r.result.costUsd,
    r.result.searches,
    ...QUICK_ITEMS.map(([id]) => r.scored?.items[id]?.predicted ?? ""),
    ...Object.values(CATEGORY_FOR).map((c) => r.scored?.items[`cat:${c}`]?.predicted ?? ""),
  ].join(",");
writeFileSync(join(outDir, "scores.csv"), [csvHead.join(","), ...rows.map(csvRow)].join("\n") + "\n");
console.log(`Report: ${join(outDir, "index.html")}\n${findings.map((f) => `- ${f.replace(/\*\*/g, "")}`).join("\n")}`);
void configId;
