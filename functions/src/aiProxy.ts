import type { ProviderId, ServerConfig } from "./config.js";
import { error, identify, isResult, type HttpRequest, type HttpResult, type VerifyIdToken } from "./http.js";
import type { AppSettings, Store } from "./store.js";
import { DEFAULT_PRICES, estimateCost, extractUsage, priceFor } from "./usage.js";

/**
 * The included-key AI proxy.
 *
 * The web app's provider code is unchanged: in "included AI" mode it points its requests here
 * instead of at the provider, with the person's Firebase ID token in place of an API key. This
 * handler checks who they are and that they're allowed, checks the request is one the app makes
 * (an allowed endpoint and model), adds the real key, forwards it, and records token usage.
 *
 * Paths: /<provider>/<provider path>, optionally prefixed with /api/ai (the Hosting rewrite).
 */

const UPSTREAMS: Record<ProviderId, string> = {
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com",
  gemini: "https://generativelanguage.googleapis.com",
};

const PROVIDER_LABEL: Record<ProviderId, string> = { anthropic: "Anthropic", openai: "OpenAI", gemini: "Google" };

const MAX_BODY_BYTES = 12 * 1024 * 1024;
const MAX_OUTPUT_TOKENS = 16_000;
const MAX_SEARCHES = 8;
const UPSTREAM_TIMEOUT_MS = 280_000;

export interface ProxyDeps {
  config: ServerConfig;
  /** The included key, or undefined if it isn't configured. */
  apiKey: string | undefined;
  store: Store;
  verify: VerifyIdToken;
  fetch: typeof fetch;
  now?: () => Date;
  log?: (message: string, data?: unknown) => void;
}

export function defaultSettings(config: ServerConfig): AppSettings {
  return { dailyRequestLimit: config.defaultDailyRequestLimit, prices: DEFAULT_PRICES };
}

function corsHeaders(req: HttpRequest, config: ServerConfig): Record<string, string> | null {
  const origin = req.headers.origin;
  if (!origin) return {}; // not a browser cross-origin call; the token check still applies
  if (!config.allowedOrigins.has(origin)) return null;
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    // The Anthropic SDK adds its own x-stainless-* headers; allow whatever the browser asks for.
    "Access-Control-Allow-Headers": req.headers["access-control-request-headers"]?.slice(0, 2000) || "authorization, content-type",
    "Access-Control-Expose-Headers": "x-cms-error, retry-after",
    "Access-Control-Max-Age": "3600",
    Vary: "Origin",
  };
}

interface Route {
  provider: ProviderId;
  upstreamPath: string;
}

function route(path: string): Route | null {
  const m = /^(?:\/api\/ai)?\/(anthropic|openai|gemini)(\/[\w.:/-]*)$/.exec(path);
  return m ? { provider: m[1] as ProviderId, upstreamPath: m[2]! } : null;
}

type Json = Record<string, unknown>;

/**
 * Checks the request is one the app makes and tightens it; returns the model, or an error.
 * Only non-streaming generate calls are allowed, with output and web searches capped.
 */
function checkRequest(r: Route, query: string, body: Json): { model: string } | string {
  if (body.stream === true) return "Streaming isn't supported.";
  if (r.provider === "anthropic") {
    if (r.upstreamPath !== "/v1/messages" || !/^(beta=true)?$/.test(query)) return "Unsupported endpoint.";
    body.max_tokens = Math.min(Number(body.max_tokens) || MAX_OUTPUT_TOKENS, MAX_OUTPUT_TOKENS);
    if (Array.isArray(body.tools)) {
      for (const t of body.tools as Json[]) {
        if (typeof t?.type !== "string" || !t.type.startsWith("web_search_")) return "Unsupported tool.";
        t.max_uses = Math.min(Number(t.max_uses) || MAX_SEARCHES, MAX_SEARCHES);
      }
    }
    // A container id is sent back when resuming a paused web-search turn; nothing else is needed.
    if ("mcp_servers" in body || ("container" in body && typeof body.container !== "string")) return "Unsupported request.";
    return { model: String(body.model ?? "") };
  }
  if (r.provider === "openai") {
    if (r.upstreamPath !== "/v1/responses" || query) return "Unsupported endpoint.";
    body.store = false;
    if ("previous_response_id" in body || "background" in body) return "Unsupported request.";
    if (Array.isArray(body.tools) && (body.tools as Json[]).some((t) => t?.type !== "web_search")) return "Unsupported tool.";
    if ("max_tool_calls" in body || Array.isArray(body.tools)) body.max_tool_calls = Math.min(Number(body.max_tool_calls) || MAX_SEARCHES, MAX_SEARCHES);
    if (body.max_output_tokens === undefined || Number(body.max_output_tokens) > 32_000) body.max_output_tokens = 32_000;
    return { model: String(body.model ?? "") };
  }
  const m = /^\/v1beta\/models\/([\w.-]+):generateContent$/.exec(r.upstreamPath);
  if (!m || query) return "Unsupported endpoint.";
  if (Array.isArray(body.tools) && (body.tools as Json[]).some((t) => !t || Object.keys(t).join() !== "googleSearch")) return "Unsupported tool.";
  return { model: m[1]! };
}

function upstreamHeaders(provider: ProviderId, req: HttpRequest, apiKey: string): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" };
  if (provider === "anthropic") {
    h["x-api-key"] = apiKey;
    h["anthropic-version"] = req.headers["anthropic-version"] ?? "2023-06-01";
    const beta = req.headers["anthropic-beta"];
    if (beta && /^[\w.,-]{1,500}$/.test(beta)) h["anthropic-beta"] = beta;
  } else if (provider === "openai") {
    h.Authorization = `Bearer ${apiKey}`;
  } else {
    h["x-goog-api-key"] = apiKey;
  }
  return h;
}

export async function handleAiProxy(req: HttpRequest, deps: ProxyDeps): Promise<HttpResult> {
  const { config, store } = deps;
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});

  const cors = corsHeaders(req, config);
  if (!cors) return error(403, "forbidden_origin", "This origin may not use the included AI.");
  const withCors = (r: HttpResult): HttpResult => ({ ...r, headers: { ...r.headers, ...cors } });

  if (req.method === "OPTIONS") return withCors({ status: 204, headers: {}, body: "" });
  if (req.method !== "POST") return withCors(error(405, "method_not_allowed", "Use POST."));

  const r = route(req.path);
  if (!r) return withCors(error(404, "not_found", "Unknown AI endpoint."));
  if (r.provider !== config.provider) {
    return withCors(error(400, "bad_request", `The included AI uses ${PROVIDER_LABEL[config.provider]}, not ${PROVIDER_LABEL[r.provider]}.`));
  }

  const who = await identify(req.headers, deps.verify, config);
  if (isResult(who)) return withCors(who);

  if (!deps.apiKey) return withCors(error(503, "not_configured", "The included AI isn't set up yet. Use your own API key for now."));

  if (!req.rawBody || req.rawBody.length === 0 || req.rawBody.length > MAX_BODY_BYTES) {
    return withCors(error(400, "bad_request", "Missing or oversized request."));
  }
  let body: Json;
  try {
    body = JSON.parse(req.rawBody.toString("utf8")) as Json;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("not an object");
  } catch {
    return withCors(error(400, "bad_request", "The request body must be JSON."));
  }

  const checked = checkRequest(r, req.query, body);
  if (typeof checked === "string") return withCors(error(400, "bad_request", checked));
  const allowedModels = new Set([config.model, config.reviewModel]);
  if (!allowedModels.has(checked.model)) {
    return withCors(error(400, "bad_request", `The included AI can't use the model "${checked.model.slice(0, 100)}".`));
  }

  const settings = await store.getSettings(defaultSettings(config));
  const reservation = await store.reserveRequest(who.email, { isAdmin: who.isAdmin, limit: settings.dailyRequestLimit, now: now() });
  if (!reservation.ok) {
    return withCors(
      reservation.reason === "not_allowed"
        ? error(403, "not_allowed", "Your account doesn't have access to the included AI. Ask an admin for access, or use your own API key.")
        : error(429, "daily_limit", "You've reached today's limit for the included AI. Try again tomorrow, or use your own API key."),
    );
  }

  const base = config.upstreamBaseUrl ? `${config.upstreamBaseUrl}/${r.provider}` : UPSTREAMS[r.provider];
  const url = `${base}${r.upstreamPath}${req.query ? `?${req.query}` : ""}`;
  const started = Date.now();
  let res: Response;
  try {
    res = await deps.fetch(url, {
      method: "POST",
      headers: upstreamHeaders(r.provider, req, deps.apiKey),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (e) {
    log("upstream fetch failed", { provider: r.provider, error: String(e) });
    await recordSafely(deps, { at: now().toISOString(), email: who.email, provider: r.provider, model: checked.model, status: 502, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, searches: 0, costUsd: null, durationMs: Date.now() - started });
    return withCors(error(502, "upstream_unreachable", `Couldn't reach ${PROVIDER_LABEL[r.provider]}. Try again.`));
  }
  const text = await res.text();

  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    // leave null; usage is unknown
  }
  const usage = res.ok ? extractUsage(r.provider, parsed) : null;
  const u = usage ?? { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, searches: 0 };
  await recordSafely(deps, {
    at: now().toISOString(),
    email: who.email,
    provider: r.provider,
    model: checked.model,
    status: res.status,
    ...u,
    costUsd: usage ? estimateCost(usage, priceFor(checked.model, settings.prices)) : res.ok ? null : 0,
    durationMs: Date.now() - started,
  });

  // The provider rejected *our* key: that's for an admin to fix, not "check your key in Settings".
  if (res.status === 401 || res.status === 403) {
    log("upstream rejected the included key", { provider: r.provider, status: res.status });
    return withCors(error(502, "upstream_auth", "The included AI key isn't working right now. Tell an admin, or use your own API key."));
  }
  const headers: Record<string, string> = { "Content-Type": res.headers.get("content-type") ?? "application/json", "Cache-Control": "no-store" };
  const retryAfter = res.headers.get("retry-after");
  if (retryAfter && /^\d{1,5}$/.test(retryAfter)) headers["Retry-After"] = retryAfter;
  return withCors({ status: res.status, headers, body: text });
}

async function recordSafely(deps: ProxyDeps, event: Parameters<Store["recordUsage"]>[0]) {
  try {
    await deps.store.recordUsage(event);
  } catch (e) {
    // Usage accounting must never fail the person's request.
    deps.log?.("recording usage failed", { error: String(e) });
  }
}

