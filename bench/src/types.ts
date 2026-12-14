import type { QuickReport, Report } from "../../web/src/lib/schema";

export type MediaType = "book" | "movie" | "tv" | "game" | "music";
export type Level = "none" | "mild" | "moderate" | "significant";
export const LEVEL_ORDER: Level[] = ["none", "mild", "moderate", "significant"];

/** One entry of corpus/works.json. */
export interface Work {
  id: string;
  title: string;
  creator: string;
  mediaType: MediaType;
  year: string;
  /** What a parent would type in the app's search box. */
  query: string;
  audience: "preschool" | "kids" | "tween" | "teen" | "adult";
  popularity: "blockbuster" | "popular" | "classic" | "moderate" | "niche";
}

export interface TruthLevel {
  level: Level;
  /** Every level a careful reviewer could defend, `level` included. */
  acceptable: Level[];
  note?: string;
}

export interface TruthFlag {
  answer: "yes" | "no" | "borderline";
  note?: string;
}

/** One file of corpus/ground-truth/, written by an independent research agent (see GROUND_TRUTH.md). */
export interface GroundTruth {
  id: string;
  title: string;
  creator: string;
  mediaType: MediaType;
  year: string;
  officialRating: string;
  summary: string;
  flags: Record<"lgbtq" | "nudity" | "selfHarm" | "mocksFaith", TruthFlag>;
  levels: Record<"violence" | "sex" | "language" | "substances" | "occult", TruthLevel>;
  categories: Record<string, TruthLevel>;
  age: { suggested: number; min: number; max: number; note?: string };
  faith: { score: number; acceptable: number[]; note?: string };
  keyFacts: string[];
  worldviewPositives: string[];
  worldviewConcerns: string[];
  certainty: "high" | "medium" | "low";
  uncertainties?: string;
  sources: { title: string; url: string }[];
}

/**
 * The three ways the app can answer:
 * - full: identify, then research (web search) and write a guide with the model under test (`analyzeMedia`);
 * - quick-search: fast mode in one grounded request with the model under test (`quickCheck`);
 * - quick-decisions: fast mode on Gemini, where the model under test identifies the title and
 *   Gemini Decision 1 answers the questions (`quickCheck` with a decisions model).
 */
export type Mode = "full" | "quick-search" | "quick-decisions";
export const MODES: Mode[] = ["full", "quick-search", "quick-decisions"];

/** USD prices. Gemini 3+ bills each search query; Gemini 2.5 bills each grounded prompt instead. */
export interface ModelPrice {
  input: number;
  output: number;
  cachedInput?: number;
  perSearch?: number;
  perGroundedPrompt?: number;
}

export interface ModelSpec {
  id: string;
  label: string;
  family: string;
  price: ModelPrice;
  priceNote?: string;
  /** Modes to run this model in by default. */
  modes: Mode[];
}

export interface BenchConfig {
  /** The identify model the app uses before a full guide (the parent then confirms the match). */
  identifyModel: string;
  decisionModel: string;
  models: ModelSpec[];
  /** Prices for models used only as helpers (the identify model, the decisions model, the judge). */
  helperPrices: Record<string, ModelPrice>;
}

/** One provider request, as the metered fetch saw it. */
export interface CallRecord {
  kind: "generate" | "decide" | "other";
  model: string;
  /** Wall-clock time of the request, excluding time spent waiting out rate limits. */
  ms: number;
  status: number;
  grounded: boolean;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  thoughtTokens: number;
  searches: number;
  costUsd: number;
  /** How long we waited on 429s before this request went through (not counted in `ms`). */
  throttleMs: number;
}

export interface ResultRecord {
  mode: Mode;
  model: string;
  workId: string;
  rep: number;
  startedAt: string;
  /** "quota": the key ran out of daily quota mid-run; the item is retried on the next run, never scored. */
  status: "ok" | "error" | "quota";
  error?: { kind: string; message: string };
  /** Wall-clock time a parent would wait, minus time spent waiting out our own rate limits. */
  latencyMs: number;
  throttleMs: number;
  calls: CallRecord[];
  costUsd: number;
  searches: number;
  inputTokens: number;
  outputTokens: number;
  /** quick-decisions only: the decisions model failed and the app fell back to the search check. */
  fellBack?: boolean;
  /** What the identify step found (full and quick-decisions), or the quick check's own media. */
  identified?: { title: string; creator: string; mediaType: string; year: string };
  report?: Report | QuickReport;
}
