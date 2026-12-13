import type { ProviderId } from "./config.js";

/** USD per million tokens, plus USD per web search. */
export interface Price {
  input: number;
  output: number;
  /** Price of cache-read input tokens; defaults to `input`. */
  cachedInput?: number;
  perSearch?: number;
}

/**
 * Starting prices in USD per million tokens (standard, non-batch rates), from the providers' price
 * lists as of December 2026. Admins can change these, and add prices for other models, on the admin
 * page; costs are always labelled as estimates.
 *
 * - Gemini 3.8 and 3.6 Flash are at the prices that apply from 1 January 2027 (their introductory
 *   half price ends 31 December 2026), so spending limits err high rather than low.
 * - Tiered prices use the lower tier, which is all a scan needs: Gemini 3.1 Pro up to 200K prompt
 *   tokens, Claude Haiku 5.5 up to 100K.
 * - Searches: Claude $10 per 1,000; Gemini grounding $14 per 1,000 after 5,000 free a month.
 *   OpenAI's web search price isn't set; add it on the admin page if you use OpenAI.
 */
export const DEFAULT_PRICES: Record<string, Price> = {
  // Anthropic
  "claude-fable-5-2": { input: 8, output: 40, cachedInput: 0.2, perSearch: 0.01 },
  "claude-mythos-5-2": { input: 8, output: 40, perSearch: 0.01 },
  "claude-opus-5-5": { input: 4, output: 20, cachedInput: 0.2, perSearch: 0.01 },
  "claude-sonnet-5-5": { input: 2, output: 10, cachedInput: 0.1, perSearch: 0.01 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cachedInput: 0.01, perSearch: 0.01 },
  "claude-fable-5-1": { input: 10, output: 50, perSearch: 0.01 },
  "claude-opus-5": { input: 10, output: 50, perSearch: 0.01 },
  "claude-opus-4-8": { input: 5, output: 25, cachedInput: 0.5, perSearch: 0.01 },
  "claude-opus-4-7": { input: 5, output: 25, cachedInput: 0.5, perSearch: 0.01 },
  "claude-opus-4-6": { input: 5, output: 25, cachedInput: 0.5, perSearch: 0.01 },
  "claude-opus-4-5": { input: 5, output: 25, cachedInput: 0.5, perSearch: 0.01 },
  "claude-sonnet-4-6": { input: 3, output: 15, cachedInput: 0.3, perSearch: 0.01 },
  "claude-sonnet-4-5": { input: 3, output: 15, cachedInput: 0.3, perSearch: 0.01 },
  "claude-haiku-4-5": { input: 1, output: 5, cachedInput: 0.1, perSearch: 0.01 },
  // Google
  "gemini-4-carbon": { input: 4, output: 20, cachedInput: 0.2, perSearch: 0.014 },
  "gemini-4-neon": { input: 3, output: 15, cachedInput: 0.15, perSearch: 0.014 },
  "gemini-4-hydrogen": { input: 1.5, output: 7.5, cachedInput: 0.075, perSearch: 0.014 },
  "gemini-3.1-pro-preview": { input: 2, output: 12, cachedInput: 0.2, perSearch: 0.014 },
  "gemini-3.8-flash": { input: 1.5, output: 7.5, cachedInput: 0.15, perSearch: 0.014 },
  "gemini-3.6-flash": { input: 1.5, output: 7.5, cachedInput: 0.15, perSearch: 0.014 },
  "gemini-3.5-flash": { input: 1.5, output: 9, perSearch: 0.014 },
  "gemini-3-flash-preview": { input: 0.5, output: 3, perSearch: 0.014 },
  "gemini-3.5-flash-lite": { input: 0.3, output: 2.5, cachedInput: 0.03, perSearch: 0.014 },
  "gemini-3.1-flash-lite": { input: 0.25, output: 1.5, cachedInput: 0.025, perSearch: 0.014 },
  // Decisions API: input tokens only (it has no output tokens).
  "gemini-decision-1": { input: 0.1, output: 0 },
  // OpenAI
  "gpt-6.3-astra": { input: 8, output: 40, cachedInput: 0.4 },
  "gpt-6.2-astra": { input: 8, output: 40, cachedInput: 0.4 },
  "gpt-6-astra": { input: 10, output: 50, cachedInput: 1 },
  "gpt-6.2-sol": { input: 2, output: 10, cachedInput: 0.1 },
  "gpt-6.1-sol": { input: 2, output: 10, cachedInput: 0.1 },
  "gpt-6-sol": { input: 2, output: 10, cachedInput: 0.2 },
  "gpt-6.1-terra": { input: 1, output: 5, cachedInput: 0.05 },
  "gpt-6-luna": { input: 0.1, output: 0.5, cachedInput: 0.01 },
  "gpt-5.5-pro": { input: 30, output: 180 },
  "gpt-5.4-pro": { input: 30, output: 180 },
  "gpt-5.6-sol": { input: 5, output: 30, cachedInput: 0.5 },
  "gpt-5.5": { input: 5, output: 30, cachedInput: 0.5 },
  "gpt-5.4": { input: 2.5, output: 15, cachedInput: 0.25 },
  "gpt-5.6-terra": { input: 2, output: 12, cachedInput: 0.2 },
  "gpt-5.3-codex": { input: 1.75, output: 14 },
  "gpt-5.2": { input: 1.75, output: 14 },
  "gpt-5.1": { input: 1.25, output: 10, cachedInput: 0.125 },
  "gpt-5": { input: 1.25, output: 10, cachedInput: 0.125 },
  "gpt-5.4-mini": { input: 0.75, output: 4.5, cachedInput: 0.075 },
  "gpt-5-mini": { input: 0.25, output: 2 },
  "gpt-5.4-nano": { input: 0.2, output: 1.25, cachedInput: 0.02 },
  "gpt-5.6-luna": { input: 0.2, output: 1.2, cachedInput: 0.02 },
  "gpt-5-nano": { input: 0.05, output: 0.4 },
};

/**
 * What a successful request for a model with no price counts as toward the spending limits (not
 * in the reported costs, which say "no price"). A guide takes about 3 requests and usually costs a
 * few cents in all, so this errs high: without it, a model nobody priced would never hit a limit.
 */
export const UNPRICED_REQUEST_USD = 0.05;

export interface Usage {
  /** All input tokens, cached ones included. */
  inputTokens: number;
  cachedInputTokens: number;
  /** Output tokens, reasoning/thinking included. */
  outputTokens: number;
  searches: number;
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Reads token and search counts from a provider's (successful) response body. */
export function extractUsage(provider: ProviderId, body: unknown): Usage | null {
  const b = obj(body);
  if (provider === "anthropic") {
    const u = obj(b.usage);
    if (!b.usage) return null;
    const cached = num(u.cache_read_input_tokens);
    return {
      inputTokens: num(u.input_tokens) + num(u.cache_creation_input_tokens) + cached,
      cachedInputTokens: cached,
      outputTokens: num(u.output_tokens),
      searches: num(obj(u.server_tool_use).web_search_requests),
    };
  }
  if (provider === "openai") {
    const u = obj(b.usage);
    if (!b.usage) return null;
    return {
      inputTokens: num(u.input_tokens),
      cachedInputTokens: num(obj(u.input_tokens_details).cached_tokens),
      outputTokens: num(u.output_tokens),
      searches: arr(b.output).filter((o) => obj(o).type === "web_search_call").length,
    };
  }
  // The Decisions API (fast mode): input tokens only.
  if (!b.usageMetadata && b.usage) {
    const d = obj(b.usage);
    return { inputTokens: num(d.total_input_tokens), cachedInputTokens: 0, outputTokens: num(d.total_output_tokens), searches: 0 };
  }
  const u = obj(b.usageMetadata);
  if (!b.usageMetadata) return null;
  const grounding = obj(obj(arr(b.candidates)[0]).groundingMetadata);
  return {
    inputTokens: num(u.promptTokenCount) + num(u.toolUsePromptTokenCount),
    cachedInputTokens: num(u.cachedContentTokenCount),
    outputTokens: num(u.candidatesTokenCount) + num(u.thoughtsTokenCount),
    searches: arr(grounding.webSearchQueries).length,
  };
}

/**
 * Whether a price entry covers a model: the same name, or a dated or preview version of it
 * ("claude-haiku-5-5-20261001", "gpt-5.5-2026-03-05", "gemini-3.8-flash-preview-12-2026"). A
 * different model that merely starts with the same letters ("gpt-5.5-mini" for "gpt-5.5") doesn't
 * match. web/src/components/AdminPage.tsx has the same rule.
 */
export function priceCovers(key: string, model: string): boolean {
  return model === key || (model.startsWith(key) && /^-(\d{3}|preview|latest|exp)/.test(model.slice(key.length)));
}

/** The price for a model: an exact match, else the longest entry that covers it. */
export function priceFor(model: string, prices: Record<string, Price>): Price | null {
  if (prices[model]) return prices[model]!;
  const key = Object.keys(prices)
    .filter((k) => priceCovers(k, model))
    .sort((a, b) => b.length - a.length)[0];
  return key ? prices[key]! : null;
}

/** Estimated cost in USD, or null when no price is configured for the model. */
export function estimateCost(usage: Usage, price: Price | null): number | null {
  if (!price) return null;
  const cached = Math.min(usage.cachedInputTokens, usage.inputTokens);
  const cost =
    ((usage.inputTokens - cached) * price.input + cached * (price.cachedInput ?? price.input) + usage.outputTokens * price.output) / 1e6 +
    usage.searches * (price.perSearch ?? 0);
  return Math.round(cost * 1e6) / 1e6;
}

export function isPrice(value: unknown): value is Price {
  const p = obj(value);
  const ok = (v: unknown, optional: boolean) =>
    (optional && v === undefined) || (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 10_000);
  return ok(p.input, false) && ok(p.output, false) && ok(p.cachedInput, true) && ok(p.perSearch, true);
}
