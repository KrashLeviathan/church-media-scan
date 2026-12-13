export type ProviderId = "anthropic" | "openai" | "gemini";

export interface AiImage {
  mediaType: "image/jpeg" | "image/png" | "image/webp";
  base64: string;
}

/**
 * How hard the model should think before answering. Reasoning time dominates latency, so
 * use "low" wherever the answer follows from the input (reading a cover, writing up notes).
 */
export type Effort = "low" | "medium";

export interface StructuredRequest {
  system: string;
  effort?: Effort;
  userText: string;
  image?: AiImage;
  schemaName: string;
  jsonSchema: Record<string, unknown>;
  /** Let the model use the provider's built-in web search before answering. */
  webSearch?: boolean;
  /** Upper bound on web searches, where the provider supports one. */
  maxSearches?: number;
}

/** A structured answer written after searching the web, with what the search found. */
export interface GroundedResult {
  /** The model's JSON output (not yet validated). */
  value: unknown;
  /** Pages the provider says the model read or cited (https only, deduplicated). */
  sources: WebSource[];
  /** Search queries the model actually ran, when the provider reports them. */
  queries: string[];
}

/** A free-text research request: the model searches the web and writes notes. */
export interface ResearchRequest {
  system: string;
  effort?: Effort;
  /** Upper bound on web searches, where the provider supports one. */
  maxSearches?: number;
  userText: string;
}

/**
 * A question for Gemini's Decisions API: yes/no ("noul"), one of a fixed set ("choice"), or a
 * level on an ordered scale ("score"). It answers with probabilities, never text.
 */
export type DecisionQuestion =
  | { type: "noul"; instructions: string; criteria?: { true_description: string; false_description: string } }
  | { type: "choice"; instructions: string; criteria: Record<string, string> }
  | { type: "score"; instructions: string; criteria: string[] };

export interface DecisionRequest {
  /** The shared text every question is about. */
  input: string;
  questions: Record<string, DecisionQuestion>;
}

export interface WebSource {
  title: string;
  url: string;
}

export interface ResearchResult {
  notes: string;
  /** Pages the provider says the model read or cited (https only, deduplicated). */
  sources: WebSource[];
  /** Search queries the model actually ran, when the provider reports them. */
  queries: string[];
}

export interface CallOptions {
  apiKey: string;
  model: string;
  signal?: AbortSignal;
  /** Injected in tests; defaults to the global fetch. */
  fetch?: typeof fetch;
}

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  /** Model for identifying covers: cheap and fast, with image input. */
  defaultModel: string;
  /** Model for researching and writing the guide, where judgement matters more than cost. */
  defaultReviewModel: string;
  suggestedModels: string[];
  keyUrl: string;
  keyPlaceholder: string;
  /** Gemini only: the Decisions API model fast mode uses to answer its questions. */
  decisionModel?: string;
  /** Gemini only: asks the Decisions API; returns its `answers` object (not yet validated). */
  decide?(req: DecisionRequest, opts: CallOptions): Promise<unknown>;
  /** Optional: the model codes this key can use, for the Settings autocomplete. */
  listModels?(opts: CallOptions): Promise<string[]>;
  /** Returns the model's JSON output (not yet validated). */
  generate(req: StructuredRequest, opts: CallOptions): Promise<unknown>;
  /** Searches the web, then returns JSON output plus the sources behind it (fast mode). */
  generateWithSearch(req: StructuredRequest, opts: CallOptions): Promise<GroundedResult>;
  /** Searches the web and returns notes plus the sources behind them. */
  research(req: ResearchRequest, opts: CallOptions): Promise<ResearchResult>;
}

const MAX_SOURCES = 12;

/** Detailed parent-review sites, listed first so they aren't crowded out by general pages. */
const PREFERRED = /(^|\.)(pluggedin\.com|commonsensemedia\.org|imdb\.com|kids-in-mind\.com|movieguide\.org|focusonthefamily\.com|esrb\.org|goodreads\.com|kirkusreviews\.com|slj\.com)$/;

/** Keeps https links only, drops duplicates, puts parent-review sites first, and caps the list. */
export function cleanSources(raw: { title?: string | null; url?: string | null }[]): WebSource[] {
  const out: (WebSource & { preferred: boolean })[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    let url: URL;
    try {
      url = new URL(r.url ?? "");
    } catch {
      continue;
    }
    if (url.protocol !== "https:") continue;
    const title = (r.title ?? "").replace(/\s+/g, " ").trim().slice(0, 120) || url.hostname.replace(/^www\./, "");
    // Gemini's links are opaque redirects titled with the site's domain, so de-duplicate on the title too.
    const keys = [url.href, title.toLowerCase()];
    if (keys.some((k) => seen.has(k))) continue;
    keys.forEach((k) => seen.add(k));
    const host = /^[\w.-]+\.[a-z]{2,}$/i.test(title) ? title.toLowerCase() : url.hostname;
    out.push({ title, url: url.href, preferred: PREFERRED.test(host) });
  }
  return out
    .sort((a, b) => Number(b.preferred) - Number(a.preferred))
    .slice(0, MAX_SOURCES)
    .map(({ title, url }) => ({ title, url }));
}

/** An error whose message is safe to show to the user (never includes the API key). */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly kind:
      | "auth"
      | "billing"
      | "rate_limit"
      | "unavailable"
      | "refused"
      | "truncated"
      | "bad_output"
      | "network"
      | "bad_request"
      | "other" = "other",
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export function statusToError(provider: string, status: number, detail?: string | null): ProviderError {
  if (status === 401 || status === 403) return new ProviderError(`${provider} rejected the API key. Check it in Settings.`, "auth");
  if (status === 402) {
    return new ProviderError(
      detail ? `${provider} billing problem: "${detail}"` : `${provider} says this key's account is out of credit or needs billing set up.`,
      "billing",
    );
  }
  if (status === 429) {
    return new ProviderError(
      detail ? `${provider} rate limit or quota reached: "${detail}"` : `${provider} rate limit or quota reached. Try again shortly.`,
      "rate_limit",
    );
  }
  if (status === 404) return new ProviderError(`${provider} doesn't recognise that model name. Check it in Settings.`, "other");
  // E.g. a model that can't combine web search with structured output.
  if (status === 400) return new ProviderError(`${provider} request failed (HTTP 400).`, "bad_request");
  if (RETRYABLE_STATUSES.has(status)) {
    return new ProviderError(`${provider} is overloaded or temporarily unavailable (HTTP ${status}). Wait a minute and try again.`, "unavailable");
  }
  return new ProviderError(`${provider} request failed (HTTP ${status}).`, "other");
}

/**
 * The provider's own explanation from an error response body (`{ error: { message } }`),
 * trimmed and with the API key scrubbed in case the provider echoes it back. Never throws.
 */
export async function readErrorDetail(res: Response, apiKey: string): Promise<string | null> {
  try {
    const body = (await res.json()) as { error?: { message?: unknown } };
    const message = body?.error?.message;
    if (typeof message !== "string" || !message.trim()) return null;
    let text = message.replace(/\s+/g, " ").trim();
    if (apiKey) text = text.split(apiKey).join("…");
    return text.length > 300 ? `${text.slice(0, 300)}…` : text;
  } catch {
    return null;
  }
}

/** Statuses that mean "busy right now" (e.g. Gemini's 503 "model is overloaded"), worth retrying. */
const RETRYABLE_STATUSES = new Set([408, 500, 502, 503, 504]);

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * fetch() that retries transient server errors with exponential backoff (honouring
 * Retry-After when the provider sends one). Network failures are rethrown as-is.
 */
export async function fetchWithRetry(
  doFetch: typeof fetch,
  url: string,
  init: RequestInit,
  { retries = 3, baseDelayMs = 1000 }: { retries?: number; baseDelayMs?: number } = {},
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await doFetch(url, init);
    if (res.ok || !RETRYABLE_STATUSES.has(res.status) || attempt >= retries) return res;
    const retryAfter = Number(res.headers.get("retry-after"));
    const delay = Number.isFinite(retryAfter) && retryAfter > 0
      ? Math.min(retryAfter * 1000, 10_000)
      : baseDelayMs * 2 ** attempt + Math.random() * 250;
    await res.body?.cancel().catch(() => {});
    await sleep(delay, init.signal ?? undefined);
  }
}

export function parseJsonOutput(provider: string, text: string | undefined | null): unknown {
  if (!text) throw new ProviderError(`${provider} returned an empty response.`, "bad_output");
  try {
    return JSON.parse(text);
  } catch {
    throw new ProviderError(`${provider} returned output that wasn't valid JSON.`, "bad_output");
  }
}
