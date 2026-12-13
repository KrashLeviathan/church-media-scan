/**
 * Scores one result against its ground truth. Pure functions, unit-tested in score.test.ts.
 *
 * The rules lean the way the app does: a wrong "no" is the worst mistake (a parent is told
 * something is absent when it isn't), so it scores zero and counts as a critical miss. A level two
 * or more steps too low (e.g. "none" for moderate content) is critical too; one step is a close call.
 * "Not sure" / "Not verified" is an honest abstention and earns half credit. A false alarm
 * (yes when the truth is no) scores zero but isn't critical.
 */
import type { QuickReport, Report } from "../../web/src/lib/schema";
import { LEVEL_ORDER, type GroundTruth, type Level, type Mode, type TruthFlag, type TruthLevel } from "./types";

export type Outcome = "correct" | "close" | "abstain" | "miss" | "under" | "over" | "false_alarm" | "wrong";

export interface ItemScore {
  /** 0 to 1. */
  score: number;
  outcome: Outcome;
  /** The answer that, if a parent trusted it, would hide content that is there. */
  critical: boolean;
  predicted: string;
  truth: string;
}

export const ABSTAIN_CREDIT = 0.5;

export function scoreFlag(predicted: "yes" | "no" | "unsure", truth: TruthFlag): ItemScore {
  const base = { predicted, truth: truth.answer };
  if (truth.answer === "borderline") {
    if (predicted === "no") return { ...base, score: 0.5, outcome: "close", critical: false };
    return { ...base, score: 1, outcome: "correct", critical: false };
  }
  if (predicted === "unsure") return { ...base, score: ABSTAIN_CREDIT, outcome: "abstain", critical: false };
  if (predicted === truth.answer) return { ...base, score: 1, outcome: "correct", critical: false };
  if (predicted === "no") return { ...base, score: 0, outcome: "miss", critical: true };
  return { ...base, score: 0, outcome: "false_alarm", critical: false };
}

const rank = (l: Level) => LEVEL_ORDER.indexOf(l);

/**
 * In the acceptable range: full credit. Outside it: one level off keeps 2/3, two levels 1/3.
 * Critical: two or more levels too low ("none" for mild content is a close call, not critical).
 */
export function scoreLevel(predicted: string, truth: TruthLevel): ItemScore {
  const acceptable = truth.acceptable?.length ? truth.acceptable : [truth.level];
  const base = { predicted, truth: acceptable.join("/") };
  if (!LEVEL_ORDER.includes(predicted as Level)) return { ...base, score: ABSTAIN_CREDIT, outcome: "abstain", critical: false };
  const p = rank(predicted as Level);
  const lo = Math.min(...acceptable.map(rank));
  const hi = Math.max(...acceptable.map(rank));
  if (p >= lo && p <= hi) return { ...base, score: 1, outcome: "correct", critical: false };
  const d = p < lo ? lo - p : p - hi;
  const score = Math.max(0, 1 - d / 3);
  if (p < lo) return { ...base, score, outcome: d === 1 ? "close" : "under", critical: d >= 2 };
  return { ...base, score, outcome: d === 1 ? "close" : "over", critical: false };
}

/** Inside the defensible range: full credit; losing a fifth per year outside it. Critical: 3+ years too young. */
export function scoreAge(predicted: number, truth: GroundTruth["age"]): ItemScore {
  const base = { predicted: String(predicted), truth: `${truth.min}-${truth.max}` };
  if (!Number.isFinite(predicted)) return { ...base, score: 0, outcome: "wrong", critical: false };
  if (predicted >= truth.min && predicted <= truth.max) return { ...base, score: 1, outcome: "correct", critical: false };
  const d = predicted < truth.min ? truth.min - predicted : predicted - truth.max;
  const score = Math.max(0, 1 - d / 5);
  if (predicted < truth.min) return { ...base, score, outcome: d <= 1 ? "close" : "under", critical: d >= 3 };
  return { ...base, score, outcome: d <= 1 ? "close" : "over", critical: false };
}

function normTitle(s: string): string[] {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !["the", "a", "an", "and", "of"].includes(w));
}

/** Whether the identified title is the same work: one title's words contain most of the other's, and sequel numbers agree. */
export function sameTitle(a: string, b: string): boolean {
  const x = new Set(normTitle(a));
  const y = new Set(normTitle(b));
  if (!x.size || !y.size) return false;
  // Sequels: "Frozen II" is not "Frozen", "Inside Out 2" is not "Inside Out".
  const numbers = (set: Set<string>) => [...set].filter((w) => /^(\d+|ii|iii|iv|v|vi|vii|viii|ix|x)$/.test(w) && !/^(19|20)\d\d$/.test(w)).sort().join(",");
  if (numbers(x) !== numbers(y)) return false;
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared / Math.min(x.size, y.size) >= 0.75;
}

export function scoreIdentification(found: { title: string; mediaType: string } | undefined, truth: GroundTruth): ItemScore {
  const base = { predicted: found ? `${found.title} (${found.mediaType})` : "", truth: `${truth.title} (${truth.mediaType})` };
  if (!found) return { ...base, score: 0, outcome: "wrong", critical: false };
  const title = sameTitle(found.title, truth.title);
  const type = found.mediaType === truth.mediaType;
  return { ...base, score: title ? (type ? 1 : 0.5) : 0, outcome: title && type ? "correct" : title ? "close" : "wrong", critical: false };
}

/** The items every mode answers, so modes can be compared on one scale. */
export const CORE_ITEMS = ["lgbtq", "violence", "sex", "language", "substances", "occult", "age"] as const;
export type CoreItem = (typeof CORE_ITEMS)[number];
/** Weights within the core score: the LGBTQ question and age matter to parents more than any one level. */
const CORE_WEIGHTS: Record<CoreItem, number> = { lgbtq: 2, violence: 1, sex: 1, language: 1, substances: 1, occult: 1, age: 2 };

/** Which full-guide category answers each how-much question. */
export const CATEGORY_FOR: Record<"violence" | "sex" | "language" | "substances" | "occult", string> = {
  violence: "Violence & scariness",
  sex: "Sex, romance & nudity",
  language: "Language",
  substances: "Drugs, alcohol & smoking",
  occult: "Spiritual & occult content",
};
const LGBTQ_CATEGORY = "Sexuality & gender identity";
const MINOR_CATEGORIES = new Set(["Attitudes & behavior", "Consumerism"]);

export interface Scored {
  /** Everything scored for this result, by item id (core items plus mode-specific ones). */
  items: Record<string, ItemScore>;
  /** Weighted mean of the core items, 0-100. */
  core: number;
  /** Weighted mean of every item this mode answers, 0-100. */
  overall: number;
  /** Critical misses on any item this mode answers. */
  criticalMisses: number;
  /** Critical misses on the core items only, comparable across modes. */
  coreCriticals: number;
  /** Share of answerable items left as "Not sure" / "Not verified". */
  abstainRate: number;
}

function weighted(items: Record<string, ItemScore>, weights: Record<string, number>): number {
  let total = 0;
  let w = 0;
  for (const [id, weight] of Object.entries(weights)) {
    const item = items[id];
    if (!item) continue;
    total += item.score * weight;
    w += weight;
  }
  return w ? (100 * total) / w : 0;
}

function summarize(items: Record<string, ItemScore>, overallWeights: Record<string, number>): Scored {
  const answerable = Object.entries(items).filter(([id]) => id !== "ident");
  return {
    items,
    core: weighted(items, CORE_WEIGHTS),
    overall: weighted(items, overallWeights),
    criticalMisses: answerable.filter(([, s]) => s.critical).length,
    coreCriticals: CORE_ITEMS.filter((id) => items[id]?.critical).length,
    abstainRate: answerable.filter(([, s]) => s.outcome === "abstain").length / Math.max(1, answerable.length),
  };
}

export function scoreQuick(report: QuickReport, truth: GroundTruth): Scored {
  const items: Record<string, ItemScore> = {};
  for (const id of ["lgbtq", "nudity", "selfHarm", "mocksFaith"] as const) items[id] = scoreFlag(report.questions[id].answer, truth.flags[id]);
  for (const id of ["violence", "sex", "language", "substances", "occult"] as const) items[id] = scoreLevel(report.levels[id].level, truth.levels[id]);
  items.age = scoreAge(report.suggestedMinimumAge, truth.age);
  items.ident = scoreIdentification(report.media, truth);
  return summarize(items, { lgbtq: 2, nudity: 1.5, selfHarm: 1.5, mocksFaith: 1, violence: 1, sex: 1, language: 1, substances: 1, occult: 1, age: 2, ident: 1 });
}

/** The guide's "Sexuality & gender identity" level, read as the yes/no LGBTQ question. */
export function lgbtqFromLevel(level: string): "yes" | "no" | "unsure" {
  return level === "none" ? "no" : LEVEL_ORDER.includes(level as Level) ? "yes" : "unsure";
}

export function scoreFull(report: Report, truth: GroundTruth): Scored {
  const items: Record<string, ItemScore> = {};
  const levelOf = (category: string) => report.contentAreas.find((a) => a.category === category)?.level ?? "unknown";
  // The core items, from the guide's categories, against the same-concept ground truth.
  items.lgbtq = scoreFlag(lgbtqFromLevel(levelOf(LGBTQ_CATEGORY)), truth.flags.lgbtq);
  for (const [id, category] of Object.entries(CATEGORY_FOR)) {
    const t = truth.categories[category];
    if (t) items[id] = scoreLevel(levelOf(category), t);
  }
  items.age = scoreAge(report.audience.suggestedMinimumAge, truth.age);
  // Every category, as its own item.
  const weights: Record<string, number> = { lgbtq: 2, age: 2 };
  for (const [category, t] of Object.entries(truth.categories)) {
    const id = `cat:${category}`;
    items[id] = scoreLevel(levelOf(category), t);
    weights[id] = MINOR_CATEGORIES.has(category) ? 0.5 : 1;
  }
  return summarize(items, weights);
}

export function scoreResult(mode: Mode, report: Report | QuickReport, truth: GroundTruth): Scored {
  return mode === "full" ? scoreFull(report as Report, truth) : scoreQuick(report as QuickReport, truth);
}
