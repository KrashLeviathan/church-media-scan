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
 * Starting prices, from each provider's published price list. Admins can change these, and add
 * prices for other models, on the admin page; costs are always labelled as estimates.
 */
export const DEFAULT_PRICES: Record<string, Price> = {
  "claude-opus-5-5": { input: 4, output: 20, cachedInput: 0.2, perSearch: 0.01 },
  "claude-sonnet-5-5": { input: 2, output: 10, cachedInput: 0.1, perSearch: 0.01 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cachedInput: 0.01, perSearch: 0.01 },
};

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

/** The price for a model: an exact match, else the longest configured prefix (for dated model names). */
export function priceFor(model: string, prices: Record<string, Price>): Price | null {
  if (prices[model]) return prices[model]!;
  const key = Object.keys(prices)
    .filter((k) => model.startsWith(k))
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
