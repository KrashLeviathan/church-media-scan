import type { CallRecord, ModelPrice } from "./types";

/** Token and search counts from a Gemini generateContent or Decisions API response body. */
export function geminiUsage(body: unknown) {
  const b = (body ?? {}) as Record<string, any>;
  if (b.usageMetadata) {
    const u = b.usageMetadata;
    const queries = b.candidates?.[0]?.groundingMetadata?.webSearchQueries;
    return {
      inputTokens: (u.promptTokenCount ?? 0) + (u.toolUsePromptTokenCount ?? 0),
      cachedInputTokens: u.cachedContentTokenCount ?? 0,
      outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
      thoughtTokens: u.thoughtsTokenCount ?? 0,
      searches: Array.isArray(queries) ? queries.length : 0,
    };
  }
  // The Decisions API bills input tokens only.
  const d = b.usage ?? {};
  return { inputTokens: d.total_input_tokens ?? 0, cachedInputTokens: 0, outputTokens: d.total_output_tokens ?? 0, thoughtTokens: 0, searches: 0 };
}

/** List-price cost of one request. Gemini 3+ bills each search query; Gemini 2.5 bills each grounded prompt. */
export function callCost(u: ReturnType<typeof geminiUsage>, price: ModelPrice | null): number {
  if (!price) return 0;
  const cached = Math.min(u.cachedInputTokens, u.inputTokens);
  const tokens = ((u.inputTokens - cached) * price.input + cached * (price.cachedInput ?? price.input) + u.outputTokens * price.output) / 1e6;
  const search = price.perGroundedPrompt ? (u.searches > 0 ? price.perGroundedPrompt : 0) : u.searches * (price.perSearch ?? 0);
  return tokens + search;
}

export interface MeterState {
  calls: CallRecord[];
  /** Set when a request hit a daily quota; the result of this run is then discarded. */
  quota: string | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Whether a 429 body is a per-day limit (wait until tomorrow) rather than a per-minute one (wait a bit). */
export function isDailyQuota(body: string): boolean {
  return /PerDay|per day|daily/i.test(body);
}

function retryDelayMs(body: string, attempt: number): number {
  const m = /"retryDelay":\s*"(\d+(?:\.\d+)?)s"/.exec(body);
  const hinted = m ? Number(m[1]) * 1000 : 0;
  return Math.min(90_000, Math.max(hinted, 5_000 * 2 ** attempt)) + Math.random() * 1000;
}

/**
 * A fetch for the app's provider code that records every Gemini request: time, tokens, searches
 * and list-price cost. Per-minute rate limits (429) are waited out here, so they neither slow the
 * measured latency nor trigger the app's no-search fallbacks; a per-day limit marks the run as
 * quota-hit so the runner can discard it and stop.
 */
export function meteredFetch(state: MeterState, priceFor: (model: string) => ModelPrice | null): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const bodyText = typeof init?.body === "string" ? init.body : "";
    const isDecide = url.endsWith("/decisions");
    const model = isDecide ? (safeJson(bodyText)?.model ?? "?") : (/\/models\/([\w.-]+):/.exec(url)?.[1] ?? "?");
    const grounded = bodyText.includes('"googleSearch"');

    let throttleMs = 0;
    for (let attempt = 0; ; attempt++) {
      const t0 = performance.now();
      const res = await fetch(input, init);
      if (res.status === 429) {
        const text = await res.text();
        if (isDailyQuota(text) || attempt >= 6) {
          state.quota = isDailyQuota(text) ? `${model}${grounded ? " (search)" : ""}` : `${model}: rate limit persisted`;
          return new Response(text, { status: 429, headers: res.headers });
        }
        const wait = retryDelayMs(text, attempt);
        throttleMs += wait;
        await sleep(wait);
        continue;
      }
      const text = await res.text();
      const ms = performance.now() - t0;
      const body = res.ok ? safeJson(text) : null;
      const u = geminiUsage(body);
      state.calls.push({
        kind: isDecide ? "decide" : url.includes(":generateContent") ? "generate" : "other",
        model,
        ms: Math.round(ms),
        status: res.status,
        grounded,
        ...u,
        costUsd: res.ok ? callCost(u, priceFor(model)) : 0,
        throttleMs: Math.round(throttleMs),
      });
      return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers });
    }
  };
}

function safeJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
