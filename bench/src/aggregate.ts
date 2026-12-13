/**
 * Turns raw results into per-configuration statistics (a configuration is a mode plus a model).
 * Configurations are compared on the same works: those every configuration has an answer for.
 */
import type { QuickReport, Report } from "../../web/src/lib/schema";
import { judgeKey, type JudgeRecord } from "./judge";
import { CORE_ITEMS, sameTitle, scoreResult, type Scored } from "./score";
import type { BenchConfig, GroundTruth, Mode, ResultRecord, Work } from "./types";

export interface Row {
  result: ResultRecord;
  work: Work;
  scored: Scored | null;
  judge?: JudgeRecord;
}

export interface ConfigStats {
  id: string;
  mode: Mode;
  model: string;
  label: string;
  n: number;
  successRate: number;
  /** Core accuracy, 0-100, failed runs counted as 0 (what a parent actually gets). */
  core: number;
  coreCi: number;
  /** The mode's own fuller score (all its questions or categories), 0-100. */
  overall: number;
  /** Share of works where at least one answer would hide content that is there. */
  criticalRate: number;
  criticalPerWork: number;
  abstainRate: number;
  latencyP50: number;
  latencyP90: number;
  costMean: number;
  searchesMean: number;
  /** Share of successful runs that used at least one web source. */
  searchedRate: number;
  identRate: number | null;
  fellBackRate: number | null;
  items: Record<string, { score: number; outcomes: Record<string, number> }>;
  byType: Record<string, number>;
  byPopularity: Record<string, number>;
  byAudience: Record<string, number>;
  judge: { n: number; factRecall: number; majorErrors: number; minorErrors: number; worldview: number } | null;
  priceNote?: string;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
function quantile(xs: number[], q: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const i = (s.length - 1) * q;
  const lo = Math.floor(i);
  return s[lo]! + (s[Math.min(lo + 1, s.length - 1)]! - s[lo]!) * (i - lo);
}
const ci95 = (xs: number[]) => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  const sd = Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
  return (1.96 * sd) / Math.sqrt(xs.length);
};

export const configId = (mode: Mode, model: string) => `${mode}|${model}`;
export const MODE_LABEL: Record<Mode, string> = { full: "Full guide", "quick-search": "Quick check (search)", "quick-decisions": "Quick check (Decisions API)" };

/** The last non-quota result for each (mode, model, work, rep), scored. */
export function buildRows(results: ResultRecord[], works: Work[], truth: Map<string, GroundTruth>, judgements: Map<string, JudgeRecord>): Row[] {
  const latest = new Map<string, ResultRecord>();
  for (const r of results) if (r.status !== "quota") latest.set(judgeKey(r), r);
  const workById = new Map(works.map((w) => [w.id, w]));
  const rows: Row[] = [];
  for (const r of latest.values()) {
    const gt = truth.get(r.workId);
    const work = workById.get(r.workId);
    if (!gt || !work) continue;
    const scored = r.status === "ok" && r.report ? scoreResult(r.mode, r.report, gt) : null;
    rows.push({ result: r, work, scored, judge: judgements.get(judgeKey(r)) });
  }
  return rows;
}

/** Keeps only works that every configuration answered (ok or error), so comparisons are like for like. */
export function commonWorks(rows: Row[]): { rows: Row[]; workIds: string[]; dropped: number } {
  const configs = new Set(rows.map((r) => configId(r.result.mode, r.result.model)));
  const seen = new Map<string, Set<string>>();
  for (const r of rows) seen.set(r.work.id, (seen.get(r.work.id) ?? new Set()).add(configId(r.result.mode, r.result.model)));
  const workIds = [...seen].filter(([, c]) => c.size === configs.size).map(([w]) => w);
  const keep = new Set(workIds);
  const kept = rows.filter((r) => keep.has(r.work.id));
  return { rows: kept, workIds, dropped: seen.size - workIds.length };
}

function groupMean(rows: Row[], key: (r: Row) => string): Record<string, number> {
  const groups: Record<string, number[]> = {};
  for (const r of rows) (groups[key(r)] ??= []).push(r.scored?.core ?? 0);
  return Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, mean(v)]));
}

export function aggregate(rows: Row[], config: BenchConfig, truth: Map<string, GroundTruth>): ConfigStats[] {
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const id = configId(r.result.mode, r.result.model);
    groups.set(id, [...(groups.get(id) ?? []), r]);
  }
  const stats: ConfigStats[] = [];
  for (const [id, rs] of groups) {
    const { mode, model } = rs[0]!.result;
    const ok = rs.filter((r) => r.scored);
    const spec = config.models.find((m) => m.id === model);
    const items: ConfigStats["items"] = {};
    for (const r of ok) {
      for (const [item, s] of Object.entries(r.scored!.items)) {
        const it = (items[item] ??= { score: 0, outcomes: {} });
        it.score += s.score;
        it.outcomes[s.outcome] = (it.outcomes[s.outcome] ?? 0) + 1;
      }
    }
    for (const it of Object.values(items)) it.score /= Math.max(1, ok.length);
    const identOf = (r: Row) => r.result.identified && sameTitle(r.result.identified.title, truth.get(r.work.id)!.title) && r.result.identified.mediaType === r.work.mediaType;
    const withId = rs.filter((r) => r.result.identified);
    const judged = ok.filter((r) => r.judge);
    const sources = (r: Row) => ((r.result.report as Report | QuickReport | undefined)?.sources?.length ?? 0) > 0 || r.result.searches > 0;
    const cores = rs.map((r) => r.scored?.core ?? 0);
    stats.push({
      id,
      mode,
      model,
      label: spec?.label ?? model,
      n: rs.length,
      successRate: ok.length / rs.length,
      core: mean(cores),
      coreCi: ci95(cores),
      overall: mean(rs.map((r) => r.scored?.overall ?? 0)),
      criticalRate: mean(ok.map((r) => (r.scored!.coreCriticals > 0 ? 1 : 0))),
      criticalPerWork: mean(ok.map((r) => r.scored!.coreCriticals)),
      abstainRate: mean(ok.map((r) => r.scored!.abstainRate)),
      latencyP50: quantile(ok.map((r) => r.result.latencyMs), 0.5) / 1000,
      latencyP90: quantile(ok.map((r) => r.result.latencyMs), 0.9) / 1000,
      costMean: mean(rs.map((r) => r.result.costUsd)),
      searchesMean: mean(rs.map((r) => r.result.searches)),
      searchedRate: mean(ok.map((r) => (sources(r) ? 1 : 0))),
      identRate: withId.length ? mean(withId.map((r) => (identOf(r) ? 1 : 0))) : null,
      fellBackRate: mode === "quick-decisions" ? mean(ok.map((r) => (r.result.fellBack ? 1 : 0))) : null,
      items,
      byType: groupMean(rs, (r) => r.work.mediaType),
      byPopularity: groupMean(rs, (r) => r.work.popularity),
      byAudience: groupMean(rs, (r) => r.work.audience),
      judge: judged.length
        ? {
            n: judged.length,
            factRecall: mean(judged.map((r) => mean(r.judge!.facts.map((f) => (f === "covered" ? 1 : f === "partial" ? 0.5 : 0))))),
            majorErrors: mean(judged.map((r) => r.judge!.errors.filter((e) => e.severity === "major").length)),
            minorErrors: mean(judged.map((r) => r.judge!.errors.filter((e) => e.severity === "minor").length)),
            worldview: mean(judged.map((r) => r.judge!.worldview)),
          }
        : null,
      ...(spec?.priceNote ? { priceNote: spec.priceNote } : {}),
    });
  }
  return stats.sort((a, b) => b.core - a.core);
}

/** Configurations no other one beats on both axes (lower x and higher quality). */
export function pareto(stats: ConfigStats[], x: (s: ConfigStats) => number): ConfigStats[] {
  return stats
    .filter((s) => !stats.some((o) => o !== s && x(o) <= x(s) && o.core >= s.core && (x(o) < x(s) || o.core > s.core)))
    .sort((a, b) => x(a) - x(b));
}

/**
 * The slider: at position t (0 = fastest and cheapest, 1 = best quality), the configuration with
 * the best blend of quality (weight t) and log-scaled cost and speed (weight (1 - t) / 2 each).
 */
export function sliderPick(stats: ConfigStats[], t: number): ConfigStats {
  const logNorm = (v: number, xs: number[]) => {
    const lo = Math.log(Math.min(...xs));
    const hi = Math.log(Math.max(...xs));
    return hi > lo ? (Math.log(v) - lo) / (hi - lo) : 0;
  };
  const costs = stats.map((s) => Math.max(s.costMean, 1e-5));
  const times = stats.map((s) => Math.max(s.latencyP50, 0.1));
  const qs = stats.map((s) => s.core);
  const qLo = Math.min(...qs);
  const qHi = Math.max(...qs);
  const value = (s: ConfigStats) =>
    t * (qHi > qLo ? (s.core - qLo) / (qHi - qLo) : 1) +
    ((1 - t) / 2) * (1 - logNorm(Math.max(s.costMean, 1e-5), costs)) +
    ((1 - t) / 2) * (1 - logNorm(Math.max(s.latencyP50, 0.1), times));
  return [...stats].sort((a, b) => value(b) - value(a))[0]!;
}

export { CORE_ITEMS };
