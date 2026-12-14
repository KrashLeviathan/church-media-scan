import { DEFAULT_REVIEW_PROMPT } from "../../web/src/lib/prompts";
import { ProviderError } from "../../web/src/lib/providers";
import { analyzeMedia, identifyMedia, NotFoundError, quickCheck, type AiSettings } from "../../web/src/lib/scan";
import type { Identification } from "../../web/src/lib/schema";
import { priceOf } from "./config";
import { meteredFetch, type MeterState } from "./meter";
import type { BenchConfig, Mode, ResultRecord, Work } from "./types";

/** A parent's whole wait for one answer; anything slower counts as a failure. */
const TIMEOUT_MS = 240_000;

/** The match the parent confirms before a full guide, as the confirm step would leave it. */
function confirmed(work: Work): Identification {
  return {
    found: true,
    title: work.title,
    creator: work.creator,
    mediaType: work.mediaType,
    year: work.year,
    isbn: "",
    confidence: "high",
    notes: "Confirmed by the parent.",
  };
}

/**
 * Runs one work through one of the app's pipelines with the model under test, using the app's own
 * code (web/src/lib/scan.ts) and prompts, so the benchmark measures exactly what parents get.
 *
 * - full: the identify model reads the typed title (as in the app), the parent confirms the right
 *   work, then the model under test researches and writes the guide. No catalog data is passed
 *   (the app adds Open Library / Google Books data for books only).
 * - quick-search: fast mode with the model under test as the identify model, no decisions model.
 * - quick-decisions: fast mode with the model under test as the identify model and Decision 1.
 */
export async function runPipeline(config: BenchConfig, apiKey: string, mode: Mode, model: string, work: Work, rep: number): Promise<ResultRecord> {
  const state: MeterState = { calls: [], quota: null };
  const fetchImpl = meteredFetch(state, (m) => priceOf(config, m));
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const base: AiSettings = { provider: "gemini", apiKey, model, fetch: fetchImpl };
  const startedAt = new Date().toISOString();
  const t0 = performance.now();

  let report: ResultRecord["report"];
  let identified: ResultRecord["identified"];
  let fellBack: boolean | undefined;
  let error: ResultRecord["error"];
  try {
    if (mode === "full") {
      const settings = { ...base, model: config.identifyModel, reviewModel: model };
      const id = await identifyMedia(settings, { typedQuery: work.query }, signal);
      identified = { title: id.title, creator: id.creator, mediaType: id.mediaType, year: id.year };
      report = await analyzeMedia(settings, confirmed(work), [], DEFAULT_REVIEW_PROMPT, signal);
    } else {
      const settings = mode === "quick-decisions" ? { ...base, decisionModel: config.decisionModel } : base;
      const quick = await quickCheck(settings, { typedQuery: work.query }, signal);
      report = quick;
      identified = { ...quick.media };
      if (mode === "quick-decisions") fellBack = quick.method !== "decisions";
    }
  } catch (e) {
    error = {
      kind: e instanceof NotFoundError ? "not_found" : e instanceof ProviderError ? e.kind : (e as Error).name === "TimeoutError" ? "timeout" : "exception",
      message: String((e as Error).message ?? e).slice(0, 300),
    };
  }

  const throttleMs = state.calls.reduce((s, c) => s + c.throttleMs, 0);
  const sum = (k: "costUsd" | "searches" | "inputTokens" | "outputTokens") => state.calls.reduce((s, c) => s + c[k], 0);
  return {
    mode,
    model,
    workId: work.id,
    rep,
    startedAt,
    status: state.quota ? "quota" : error ? "error" : "ok",
    ...(state.quota ? { error: { kind: "quota", message: state.quota } } : error ? { error } : {}),
    latencyMs: Math.round(performance.now() - t0 - throttleMs),
    throttleMs,
    calls: state.calls,
    costUsd: Math.round(sum("costUsd") * 1e6) / 1e6,
    searches: sum("searches"),
    inputTokens: sum("inputTokens"),
    outputTokens: sum("outputTokens"),
    ...(fellBack !== undefined ? { fellBack } : {}),
    ...(identified ? { identified } : {}),
    ...(report ? { report } : {}),
  };
}
