import { createHash } from "node:crypto";
import type { ProviderId, ServerConfig } from "./config.js";
import { error, identify, isResult, type HttpRequest, type HttpResult, type VerifyIdToken } from "./http.js";
import { DEFAULT_FOLLOW_UP_LIMITS, featureOn } from "./features.js";
import { allowedModels, TASK_IDS, type TaskId } from "./routing.js";
import { ATTEMPTS, type AppSettings, type Attempt, type Member, type Reservation, type Store, type UsageEvent } from "./store.js";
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

/** Hard ceiling, checked before anything else; admins set the real limit (maxRequestKB) below it. */
export const MAX_BODY_BYTES = 10 * 1024 * 1024;
/** Image types the app sends (it re-encodes every photo as JPEG) and the providers all accept. */
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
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

/**
 * Size limits for included-AI requests. The app sends one photo of at most 1024 px (usually
 * 100–400 KB), so these leave plenty of room while stopping anyone who calls the function directly
 * from sending many or huge images, files or long texts on the site's key.
 */
export const DEFAULT_SIZE_LIMITS = { maxImagesPerRequest: 1, maxImageKB: 1500, maxRequestKB: 4096 } as const;

/**
 * Estimated spending per person on the site's key (see Prices on /admin). A guide usually costs a
 * few cents, so these allow normal use and stop anyone running up a large bill. Admins can change them.
 */
export const DEFAULT_SPEND_LIMITS = { dailySpendLimitUsd: 0.5, monthlySpendLimitUsd: 5 } as const;

export function defaultSettings(config: ServerConfig): AppSettings {
  return {
    dailyRequestLimit: config.defaultDailyRequestLimit,
    prices: DEFAULT_PRICES,
    ...DEFAULT_SIZE_LIMITS,
    ...DEFAULT_SPEND_LIMITS,
    includedAiEnabled: true,
    routing: config.defaultRouting,
    features: { followUps: "off", backgroundScans: "off" },
    ...DEFAULT_FOLLOW_UP_LIMITS,
  };
}

/**
 * What the app says about a request, for the model-health report on /admin: which part of which
 * scan level it is for (x-cms-task), whether it is the task's own model or a fallback
 * (x-cms-attempt), and, on a fallback, why the app gave up on the previous model when the provider
 * didn't report an error (x-cms-prior-failure: "<model> <reason>"). Anything malformed is ignored.
 */
export function requestTags(headers: HttpRequest["headers"]): Pick<UsageEvent, "task" | "attempt" | "priorFailure"> {
  const task = (TASK_IDS as readonly string[]).includes(headers["x-cms-task"] ?? "") ? (headers["x-cms-task"] as TaskId) : null;
  const attempt = (ATTEMPTS as readonly string[]).includes(headers["x-cms-attempt"] ?? "") ? (headers["x-cms-attempt"] as Attempt) : null;
  const m = /^([\w.-]{1,100}) (bad_output|truncated|refused)$/.exec(headers["x-cms-prior-failure"] ?? "");
  return { task, attempt: task ? attempt : null, priorFailure: task && m ? { model: m[1]!, reason: REASONS[m[2]!]! } : null };
}

const REASONS: Record<string, string> = {
  bad_output: "Answer not in the expected shape",
  truncated: "Answer cut off",
  refused: "Declined to answer",
};

const usd = (n: number) => `$${n.toFixed(2)}`;

/**
 * Which guide a follow-up question is about (x-cms-guide, a key the app derives from the guide), as
 * the per-guide count stores it: hashed, so the member record never holds a guide's share key.
 */
export function followUpKey(header: string | undefined): string | null {
  if (!header || !/^[\w-]{8,64}$/.test(header)) return null;
  return createHash("sha256").update(header).digest("hex").slice(0, 24);
}

/**
 * Tightens a follow-up request's web search to the admin's limit: Anthropic's max_uses and OpenAI's
 * max_tool_calls (Gemini has no limit to set). With a limit of 0, a request that asks to search is refused.
 */
export function capFollowUpSearches(provider: ProviderId, body: Json, max: number): string | null {
  const tools = Array.isArray(body.tools) ? (body.tools as Json[]) : [];
  if (tools.length === 0) return null;
  if (max <= 0) return "Follow-up questions are answered without web search.";
  if (provider === "anthropic") for (const t of tools) t.max_uses = Math.min(Number(t.max_uses) || max, max);
  if (provider === "openai") body.max_tool_calls = Math.min(Number(body.max_tool_calls) || max, max);
  return null;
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
    "Access-Control-Expose-Headers": "x-cms-error, x-cms-followups-left, retry-after",
    "Access-Control-Max-Age": "3600",
    Vary: "Origin",
  };
}

export interface Route {
  provider: ProviderId;
  upstreamPath: string;
}

/** The provider and its path in /<provider>/<provider path> (optionally under /api/ai). */
export function route(path: string): Route | null {
  const m = /^(?:\/api\/ai)?\/(anthropic|openai|gemini)(\/[\w.:/-]*)$/.exec(path);
  return m ? { provider: m[1] as ProviderId, upstreamPath: m[2]! } : null;
}

export type Json = Record<string, unknown>;

/**
 * The request fields the app's own provider code sends (web/src/lib/providers/*), and nothing else.
 * Anything more (another service tier, a stored prompt or cached context, a higher output limit,
 * extended thinking, ...) is refused, so the site's key can only be used the way the app uses it.
 * web/src/lib/proxyContract.test.ts runs the app's real requests through these checks.
 */
const ALLOWED_FIELDS: Record<ProviderId, ReadonlySet<string>> = {
  anthropic: new Set(["model", "max_tokens", "system", "messages", "output_config", "tools", "container", "fallbacks"]),
  openai: new Set(["model", "instructions", "input", "tools", "max_tool_calls", "max_output_tokens", "reasoning", "text", "store"]),
  gemini: new Set(["systemInstruction", "contents", "generationConfig", "tools"]),
};

/** Fast mode's Decisions API request: one shared text input and a few questions. */
const DECISION_FIELDS = new Set(["model", "input", "questions"]);
const MAX_DECISION_QUESTIONS = 20;
const QUESTION_TYPES = new Set(["noul", "choice", "score"]);

/**
 * Checks a Gemini Decisions API request. Only text input (the app sends the identified title, not
 * the photo), so no media or URLs the provider would fetch; and a handful of questions.
 */
function checkDecisions(body: Json): { model: string } | string {
  const extra = Object.keys(body).find((k) => !DECISION_FIELDS.has(k));
  if (extra) return `Unsupported request field "${extra.slice(0, 50)}".`;
  const input = body.input;
  const blocks = typeof input === "string" ? [] : Array.isArray(input) ? (input as unknown[]) : null;
  if (blocks === null) return "Unsupported input.";
  if (blocks.some((b) => !b || typeof b !== "object" || Object.keys(b).join() !== "type,text" || (b as Json).type !== "text" || typeof (b as Json).text !== "string")) {
    return "Only text can be sent to the decisions model.";
  }
  const questions = body.questions;
  if (!questions || typeof questions !== "object" || Array.isArray(questions)) return "Unsupported questions.";
  const list = Object.values(questions as Json);
  if (list.length === 0 || list.length > MAX_DECISION_QUESTIONS) return `Ask between 1 and ${MAX_DECISION_QUESTIONS} questions.`;
  if (list.some((q) => !q || typeof q !== "object" || !QUESTION_TYPES.has((q as Json).type as string))) return "Unsupported question.";
  return { model: String(body.model ?? "") };
}

/** The reasoning effort levels the app asks for. */
const EFFORTS = new Set(["low", "medium"]);

/** An error if `value` is present and isn't an object with only `allowed` keys. */
function onlyKeys(value: unknown, allowed: string[], what: string): string | null {
  if (value === undefined) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) return `Unsupported ${what}.`;
  const extra = Object.keys(value).find((k) => !allowed.includes(k));
  return extra ? `Unsupported ${what} setting "${extra.slice(0, 50)}".` : null;
}

function badEffort(effort: unknown): string | null {
  return effort === undefined || EFFORTS.has(effort as string) ? null : "Unsupported reasoning effort.";
}

/**
 * Checks the request is one the app makes and tightens it; returns the model, or an error.
 * Only non-streaming generate calls are allowed, with output and web searches capped.
 */
function checkRequest(r: Route, query: string, body: Json): { model: string; decision?: true } | string {
  if (body.stream === true) return "Streaming isn't supported.";
  if (r.provider === "gemini" && r.upstreamPath === "/v1beta/decisions") {
    if (query) return "Unsupported endpoint.";
    const checked = checkDecisions(body);
    return typeof checked === "string" ? checked : { ...checked, decision: true };
  }
  const extra = Object.keys(body).find((k) => !ALLOWED_FIELDS[r.provider].has(k));
  if (extra) return `Unsupported request field "${extra.slice(0, 50)}".`;
  if ("tools" in body && !Array.isArray(body.tools)) return "Unsupported tool.";
  if (r.provider === "anthropic") {
    const config = body.output_config as Json | undefined;
    const bad = onlyKeys(config, ["effort", "format"], "output") ?? badEffort(config?.effort);
    if (bad) return bad;
    if (body.fallbacks !== undefined && body.fallbacks !== "default") return "Unsupported request.";
    if (r.upstreamPath !== "/v1/messages" || !/^(beta=true)?$/.test(query)) return "Unsupported endpoint.";
    body.max_tokens = Math.min(Number(body.max_tokens) || MAX_OUTPUT_TOKENS, MAX_OUTPUT_TOKENS);
    if (Array.isArray(body.tools)) {
      for (const t of body.tools as Json[]) {
        if (typeof t?.type !== "string" || !t.type.startsWith("web_search_")) return "Unsupported tool.";
        t.max_uses = Math.min(Number(t.max_uses) || MAX_SEARCHES, MAX_SEARCHES);
      }
    }
    // A container id is sent back when resuming a paused web-search turn; nothing else is needed.
    if ("container" in body && typeof body.container !== "string") return "Unsupported request.";
    return { model: String(body.model ?? "") };
  }
  if (r.provider === "openai") {
    if (r.upstreamPath !== "/v1/responses" || query) return "Unsupported endpoint.";
    body.store = false;
    const reasoning = body.reasoning as Json | undefined;
    const bad = onlyKeys(reasoning, ["effort"], "reasoning") ?? badEffort(reasoning?.effort) ?? onlyKeys(body.text, ["format"], "text");
    if (bad) return bad;
    if (Array.isArray(body.tools) && (body.tools as Json[]).some((t) => t?.type !== "web_search")) return "Unsupported tool.";
    if ("max_tool_calls" in body || Array.isArray(body.tools)) body.max_tool_calls = Math.min(Number(body.max_tool_calls) || MAX_SEARCHES, MAX_SEARCHES);
    if (body.max_output_tokens === undefined || Number(body.max_output_tokens) > 32_000) body.max_output_tokens = 32_000;
    return { model: String(body.model ?? "") };
  }
  const m = /^\/v1beta\/models\/([\w.-]+):generateContent$/.exec(r.upstreamPath);
  if (!m || query) return "Unsupported endpoint.";
  if (Array.isArray(body.tools) && (body.tools as Json[]).some((t) => !t || Object.keys(t).join() !== "googleSearch")) return "Unsupported tool.";
  // No output limit or thinking budget of the caller's choosing: the model's defaults apply.
  const config = body.generationConfig as Json | undefined;
  const thinking = config?.thinkingConfig as Json | undefined;
  const bad =
    onlyKeys(config, ["responseMimeType", "responseJsonSchema", "thinkingConfig"], "generation") ??
    onlyKeys(thinking, ["thinkingLevel"], "thinking") ??
    badEffort(thinking?.thinkingLevel);
  if (bad) return bad;
  return { model: m[1]! };
}

interface FoundImage {
  mediaType: string;
  base64: string;
}

/**
 * Finds the images in a request, wherever they sit, and refuses other kinds of attachment: images
 * by URL or uploaded file id (the provider would fetch them, and their size can't be checked here),
 * and documents or files such as PDFs. Returns the images, or an error.
 */
function findImages(provider: ProviderId, body: Json): FoundImage[] | string {
  const images: FoundImage[] = [];
  const stack: unknown[] = [body];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      for (const item of node) stack.push(item);
      continue;
    }
    const o = node as Json;
    if (provider === "anthropic") {
      if (o.type === "document" || o.type === "container_upload") return "Only photos can be attached.";
      if (o.type === "image") {
        const src = o.source as Json | undefined;
        if (src?.type !== "base64") return "Photos must be sent inline.";
        images.push({ mediaType: String(src.media_type), base64: String(src.data ?? "") });
        continue;
      }
    } else if (provider === "openai") {
      if (o.type === "input_file") return "Only photos can be attached.";
      if (o.type === "input_image") {
        const m = /^data:([\w/+.-]+);base64,/.exec(typeof o.image_url === "string" ? o.image_url : "");
        if (!m) return "Photos must be sent inline.";
        images.push({ mediaType: m[1]!, base64: (o.image_url as string).slice(m[0].length) });
        continue;
      }
    } else {
      if ("fileData" in o || "file_data" in o) return "Photos must be sent inline.";
      const inline = (o.inlineData ?? o.inline_data) as Json | undefined;
      if (inline && typeof inline === "object") {
        images.push({ mediaType: String(inline.mimeType ?? inline.mime_type), base64: String(inline.data ?? "") });
        continue;
      }
    }
    for (const value of Object.values(o)) stack.push(value);
  }
  return images;
}

/** Checks a request's size and photos against the admin's limits; returns the refusal, or null. */
function checkSize(provider: ProviderId, rawBytes: number, body: Json, settings: AppSettings): HttpResult | null {
  if (rawBytes > settings.maxRequestKB * 1024) {
    return error(413, "too_large", `That request is too large for the included AI (${settings.maxRequestKB} KB max).`);
  }
  const images = findImages(provider, body);
  if (typeof images === "string") return error(400, "bad_request", images);
  if (images.length > settings.maxImagesPerRequest) {
    return error(
      400,
      "bad_request",
      settings.maxImagesPerRequest === 1
        ? "The included AI accepts one photo at a time."
        : `The included AI accepts at most ${settings.maxImagesPerRequest} photos at a time.`,
    );
  }
  for (const img of images) {
    if (!IMAGE_TYPES.has(img.mediaType)) return error(400, "bad_request", "Photos must be JPEG, PNG or WebP.");
    // Decoded size of the base64 data, without decoding it.
    const bytes = Math.floor((img.base64.length * 3) / 4) - (img.base64.endsWith("==") ? 2 : img.base64.endsWith("=") ? 1 : 0);
    if (bytes > settings.maxImageKB * 1024) {
      return error(413, "too_large", `That photo is too large for the included AI (${settings.maxImageKB} KB max).`);
    }
  }
  return null;
}

function upstreamHeaders(provider: ProviderId, headers: HttpRequest["headers"], apiKey: string): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" };
  if (provider === "anthropic") {
    h["x-api-key"] = apiKey;
    const version = headers["anthropic-version"];
    h["anthropic-version"] = version && /^\d{4}-\d{2}-\d{2}$/.test(version) ? version : "2023-06-01";
    const beta = headers["anthropic-beta"];
    if (beta && /^[\w.,-]{1,500}$/.test(beta)) h["anthropic-beta"] = beta;
  } else if (provider === "openai") {
    h.Authorization = `Bearer ${apiKey}`;
  } else {
    h["x-goog-api-key"] = apiKey;
  }
  return h;
}

const notAllowed = () =>
  error(403, "not_allowed", "Your account doesn't have access to the included AI. Ask an admin for access, or use your own API key.");

/** The included AI's answer when a person's access or limits refuse a request (see decideReservation). */
export function limitRefusal(reason: Extract<Reservation, { ok: false }>["reason"], settings: AppSettings): HttpResult {
  const refusal = {
    not_allowed: notAllowed,
    daily_limit: () => error(429, "daily_limit", "You've reached today's limit for the included AI. Try again tomorrow, or use your own API key."),
    daily_spend: () =>
      error(429, "spend_limit", `You've used today's ${usd(settings.dailySpendLimitUsd)} of included AI. Try again tomorrow, or use your own API key.`),
    monthly_spend: () =>
      error(429, "spend_limit", `You've used this month's ${usd(settings.monthlySpendLimitUsd)} of included AI. It starts again on the 1st, or you can use your own API key.`),
    followup_limit: () =>
      error(
        429,
        "followup_limit",
        `You've asked the most follow-up questions the included AI allows for this guide (${settings.followUpsPerGuide}). You can ask more with your own API key.`,
        { "x-cms-followups-left": "0" },
      ),
  }[reason];
  return refusal();
}

export async function handleAiProxy(req: HttpRequest, deps: ProxyDeps): Promise<HttpResult> {
  const { config, store } = deps;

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

  // Anyone with a Google account gets this far. Turn away people without access before reading
  // what could be megabytes of JSON; reserveRequest checks again, atomically, before forwarding.
  const member = who.isAdmin ? null : await store.getMember(who.email);
  if (!who.isAdmin && !member?.allowed) return withCors(notAllowed());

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

  const ai = { route: r, query: req.query, body, rawBytes: req.rawBody.length, headers: req.headers };
  return withCors(await forwardAiRequest({ email: who.email, isAdmin: who.isAdmin, member }, ai, { ...deps, apiKey: deps.apiKey }));
}

/** Who an included-AI request is for: a signed-in person (the proxy), or a background scan's owner (scanWorker.ts). */
export interface AiCaller {
  email: string;
  isAdmin: boolean;
  /** Their member record, if they have one (admins may not). */
  member: Member | null;
}

/** One included-AI request, parsed. */
export interface AiRequest {
  route: Route;
  query: string;
  body: Json;
  /** Size of the request body as sent, for the size limit. */
  rawBytes: number;
  /** For the task tags (x-cms-*) and Anthropic's version headers. */
  headers: HttpRequest["headers"];
  /** Cancels the request (a background scan that was cancelled); it then throws the abort reason. */
  signal?: AbortSignal;
}

/**
 * Everything the included AI does with a request once it knows who it is for: checks it's one the
 * app makes, applies the switch, the allowed models, the follow-up rules, the size, daily and
 * spending limits, adds the key, forwards it and records the usage. Shared by the `ai` proxy and
 * background scans, so both are held to the same rules. Returns the response without CORS headers.
 */
export async function forwardAiRequest(who: AiCaller, ai: AiRequest, deps: Omit<ProxyDeps, "verify"> & { apiKey: string }): Promise<HttpResult> {
  const { config, store } = deps;
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});
  const { route: r, body } = ai;
  const checked = checkRequest(r, ai.query, body);
  if (typeof checked === "string") return error(400, "bad_request", checked);
  const settings = await store.getSettings(defaultSettings(config));
  if (!settings.includedAiEnabled) {
    return error(503, "switched_off", "An admin has switched the included AI off for now. Use your own API key in AI settings.");
  }
  // Only the models the admin set for the scan levels (and their fallbacks): the decisions endpoint
  // takes the decisions step's models, and the others the rest.
  const allowed = allowedModels(settings.routing);
  if (!(checked.decision ? allowed.decide : allowed.generate).has(checked.model)) {
    return error(400, "bad_request", `The included AI can't use the model "${checked.model.slice(0, 100)}".`);
  }
  const tags = requestTags(ai.headers);
  // Follow-up questions: only for people the feature is on for, about one guide, with the admin's search limit.
  let followUp: { guide: string; perGuide: number } | undefined;
  if (tags.task === "followup.answer") {
    if (!featureOn(settings.features.followUps, { signedIn: true, isAdmin: who.isAdmin, canary: !!who.member?.canary })) {
      return error(403, "feature_off", "Follow-up questions aren't available on your account right now.");
    }
    const guide = followUpKey(ai.headers["x-cms-guide"]);
    if (!guide) return error(400, "bad_request", "Say which guide the question is about.");
    const bad = capFollowUpSearches(r.provider, body, settings.followUpMaxSearches);
    if (bad) return error(400, "bad_request", bad);
    // A question's fallbacks are part of the same question, so only its first request counts.
    if (tags.attempt !== "fallback" && tags.attempt !== "global") followUp = { guide, perGuide: settings.followUpsPerGuide };
  }
  // Size limits come before the daily count, so a refused request doesn't use up one of the day's requests.
  const tooBig = checkSize(r.provider, ai.rawBytes, body, settings);
  if (tooBig) return tooBig;
  const reservation = await store.reserveRequest(who.email, {
    isAdmin: who.isAdmin,
    limit: settings.dailyRequestLimit,
    dailySpendUsd: settings.dailySpendLimitUsd,
    monthlySpendUsd: settings.monthlySpendLimitUsd,
    now: now(),
    ...(followUp ? { followUp } : {}),
  });
  if (!reservation.ok) return limitRefusal(reservation.reason, settings);

  const base = config.upstreamBaseUrl ? `${config.upstreamBaseUrl}/${r.provider}` : UPSTREAMS[r.provider];
  const url = `${base}${r.upstreamPath}${ai.query ? `?${ai.query}` : ""}`;
  const started = Date.now();
  const timeout = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS);
  let res: Response;
  let text: string;
  try {
    res = await deps.fetch(url, {
      method: "POST",
      headers: upstreamHeaders(r.provider, ai.headers, deps.apiKey),
      body: JSON.stringify(body),
      signal: ai.signal ? AbortSignal.any([timeout, ai.signal]) : timeout,
    });
    text = await res.text();
  } catch (e) {
    const cancelled = !!ai.signal?.aborted;
    if (!cancelled) log("upstream fetch failed", { provider: r.provider, error: String(e) });
    const status = cancelled ? 499 : 502;
    await recordSafely(deps, { at: now().toISOString(), email: who.email, provider: r.provider, model: checked.model, status, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, searches: 0, costUsd: cancelled ? 0 : null, durationMs: Date.now() - started, ...tags });
    if (cancelled) throw ai.signal!.reason ?? new DOMException("Cancelled", "AbortError");
    return error(502, "upstream_unreachable", `Couldn't reach ${PROVIDER_LABEL[r.provider]}. Try again.`);
  }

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
    ...tags,
  });

  // The provider rejected *our* key: that's for an admin to fix, not "check your key in Settings".
  if (res.status === 401 || res.status === 403) {
    log("upstream rejected the included key", { provider: r.provider, status: res.status, ...providerError(parsed) });
    return error(502, "upstream_auth", "The included AI key isn't working right now. Tell an admin, or use your own API key.");
  }
  const headers: Record<string, string> = { "Content-Type": res.headers.get("content-type") ?? "application/json", "Cache-Control": "no-store" };
  const retryAfter = res.headers.get("retry-after");
  if (retryAfter && /^\d{1,5}$/.test(retryAfter)) headers["Retry-After"] = retryAfter;
  if (reservation.followUpsLeft !== null) headers["x-cms-followups-left"] = String(reservation.followUpsLeft);
  if (res.ok) return { status: res.status, headers, body: text };

  // The provider's own error message can name the key's Cloud project, organisation or quotas, so
  // it stays in the logs; the browser gets a message of our own in the provider's error shape.
  log("upstream error", { provider: r.provider, model: checked.model, status: res.status, ...providerError(parsed) });
  const message = upstreamMessage(r.provider, res.status);
  return {
    status: res.status,
    headers: { ...headers, "Content-Type": "application/json; charset=utf-8", "x-cms-error": "upstream_error" },
    body: JSON.stringify(errorBody(r.provider, res.status, message)),
  };
}

/** What the person sees when the provider refuses or fails a request (not 401/403, handled above). */
export function upstreamMessage(provider: ProviderId, status: number): string {
  const p = PROVIDER_LABEL[provider];
  if (status === 429) return `The included AI has reached ${p}'s rate limit or quota (HTTP 429). Try again in a few minutes, or use your own API key.`;
  if (status === 402) return `The included AI's ${p} account needs attention (HTTP 402). Tell an admin, or use your own API key.`;
  if (status === 404) return `${p} doesn't recognise the included AI's model (HTTP 404). Tell an admin, or use your own API key.`;
  if (status === 408 || status >= 500) return `${p} is busy right now (HTTP ${status}). Try again in a minute.`;
  return `${p} couldn't handle this request (HTTP ${status}). Try again, or use your own API key.`;
}

const ANTHROPIC_ERROR_TYPES: Record<number, string> = {
  400: "invalid_request_error",
  402: "billing_error",
  404: "not_found_error",
  408: "timeout_error",
  413: "request_too_large",
  429: "rate_limit_error",
  529: "overloaded_error",
};

const GOOGLE_STATUSES: Record<number, string> = {
  400: "INVALID_ARGUMENT",
  404: "NOT_FOUND",
  408: "DEADLINE_EXCEEDED",
  409: "ABORTED",
  429: "RESOURCE_EXHAUSTED",
  499: "CANCELLED",
  501: "UNIMPLEMENTED",
  503: "UNAVAILABLE",
  504: "DEADLINE_EXCEEDED",
};

/** An error body in the provider's own shape, so its client code (the Anthropic SDK included) reads it as usual. */
export function errorBody(provider: ProviderId, status: number, message: string): Json {
  if (provider === "anthropic") {
    return { type: "error", error: { type: ANTHROPIC_ERROR_TYPES[status] ?? (status >= 500 ? "api_error" : "invalid_request_error"), message } };
  }
  if (provider === "openai") {
    return { error: { message, type: status >= 500 ? "server_error" : "invalid_request_error", param: null, code: null } };
  }
  return { error: { code: status, message, status: GOOGLE_STATUSES[status] ?? (status >= 500 ? "INTERNAL" : "FAILED_PRECONDITION") } };
}

/** The provider's error type and message, trimmed, for the logs. Never the request. */
function providerError(parsed: unknown): { type?: string; message?: string } {
  const e = (parsed as { error?: unknown } | null)?.error;
  if (!e || typeof e !== "object") return {};
  const { type, status, message } = e as Json;
  const kind = typeof type === "string" ? type : typeof status === "string" ? status : undefined;
  return {
    ...(kind ? { type: kind.slice(0, 100) } : {}),
    ...(typeof message === "string" ? { message: message.slice(0, 500) } : {}),
  };
}

async function recordSafely(deps: Pick<ProxyDeps, "store" | "log">, event: Parameters<Store["recordUsage"]>[0]) {
  try {
    await deps.store.recordUsage(event);
  } catch (e) {
    // Usage accounting must never fail the person's request.
    deps.log?.("recording usage failed", { error: String(e) });
  }
}

