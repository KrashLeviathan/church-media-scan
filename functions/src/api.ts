import { DEFAULT_SIZE_LIMITS, DEFAULT_SPEND_LIMITS, MAX_BODY_BYTES, defaultSettings } from "./aiProxy.js";
import type { ServerConfig } from "./config.js";
import { DEFAULT_FOLLOW_UP_LIMITS, featuresView, FOLLOW_UP_RANGES, GUEST, type FeaturesView } from "./features.js";
import { handleGuides } from "./guides.js";
import { handleMetrics, metricsReport } from "./metrics.js";
import { handleScans } from "./scans.js";
import { error, identify, isResult, json, parseBody, type HttpRequest, type HttpResult, type Identity, type VerifyIdToken } from "./http.js";
import { parseRouting, routingModels, TASK_IDS, type Routing } from "./routing.js";
import { dayOf, emptyDay, FEATURE_IDS, isFeatureScope, isScanLevel, newMember, usedToday, type ScanLevel, type AppSettings, type Attempt, type DailyUsage, type Member, type Store } from "./store.js";
import { DEFAULT_PRICES, isPrice, priceFor, UNPRICED_REQUEST_USD, type Price } from "./usage.js";

/**
 * Same-origin JSON API behind the Hosting rewrite /api/** (paths may arrive with or without /api):
 *   POST /api/session            record a sign-in; returns access, the included-AI settings, features and saved preferences
 *   GET  /api/features           the features that are on for people who aren't signed in (no sign-in needed)
 *   PUT  /api/prefs              { level } remember the scan page's slider stop for this account
 *   GET  /api/admin/members      everyone who has signed in or been added
 *   POST /api/admin/members      { email, allowed?, canary? } grant or remove access, or make someone a
 *                                canary tester (adds the email if new)
 *   GET  /api/admin/usage?days=N usage and estimated cost for the last N days
 *   GET  /api/admin/metrics?days=N  how long scans and AI requests took, and feedback on guides
 *   GET  /api/admin/settings     daily limit, prices and the included-AI configuration
 *   PUT  /api/admin/settings     { dailyRequestLimit, prices, maxImagesPerRequest, maxImageKB, maxRequestKB,
 *                                  dailySpendLimitUsd, monthlySpendLimitUsd, includedAiEnabled, routing,
 *                                  features, followUpsPerGuide, followUpMaxSearches, followUpMaxQuestionChars }
 *   /api/guides/**               saved guides and history (see guides.ts)
 *   /api/scans/**                background scans with the included AI (see scans.ts)
 *   POST /api/metrics/scan       how long part of a scan took (see metrics.ts)
 */

export interface ApiDeps {
  config: ServerConfig;
  store: Store;
  verify: VerifyIdToken;
  now?: () => Date;
}

export interface SessionResponse {
  email: string;
  displayName: string | null;
  photoURL: string | null;
  isAdmin: boolean;
  /** May use the included AI key. */
  allowed: boolean;
  /** Present when allowed. */
  managed: {
    provider: ServerConfig["provider"];
    /** The models for each scan level, with fallbacks (see routing.ts). */
    routing: Routing;
    /** The deployment has the key and an admin hasn't switched the included AI off. */
    configured: boolean;
    dailyRequestLimit: number;
    usedToday: number;
  } | null;
  /** The slider stop this person last chose, on any device; null until they first move it. */
  level: ScanLevel | null;
  /** A canary tester (see features.ts). */
  canary: boolean;
  /** The features that are on for this person, with their settings. */
  features: FeaturesView;
}

export type MemberView = Member & { isAdmin: boolean };

const EMAIL = /^[^\s@/]{1,64}@[^\s@/]{1,255}\.[a-z]{2,}$/i;

export async function handleApi(req: HttpRequest, deps: ApiDeps): Promise<HttpResult> {
  const now = deps.now ?? (() => new Date());
  const path = req.path.replace(/^\/api(?=\/)/, "").replace(/\/+$/, "");
  if (path === "/guides" || path.startsWith("/guides/")) return handleGuides(req, path, { ...deps, now });
  if (path.startsWith("/metrics/")) return handleMetrics(req, path, { ...deps, now });
  if (path === "/scans" || path.startsWith("/scans/")) return handleScans(req, path, { ...deps, now });
  if (path === "/features") {
    if (req.method !== "GET") return error(405, "method_not_allowed", "Use GET.");
    const settings = await deps.store.getSettings(defaultSettings(deps.config));
    // The same for every guest, so the CDN can serve it for a minute; a change shows up within that.
    return json(200, { features: featuresView(settings, GUEST) }, { "Cache-Control": "public, max-age=60, s-maxage=60" });
  }
  const known = ["/session", "/prefs", "/admin/members", "/admin/usage", "/admin/metrics", "/admin/settings"];
  if (!known.includes(path)) return error(404, "not_found", "Not found.");

  const who = await identify(req.headers, deps.verify, deps.config);
  if (isResult(who)) return who;

  if (path === "/session") {
    if (req.method !== "POST") return error(405, "method_not_allowed", "Use POST.");
    return json(200, await session(who, deps, now()));
  }

  if (path === "/prefs") {
    if (req.method !== "PUT") return error(405, "method_not_allowed", "Use PUT.");
    const level = parseBody(req)?.level;
    if (!isScanLevel(level)) return error(400, "bad_request", "Send { level } with a level from 1 to 4.");
    await deps.store.setLevel(who.email, level);
    return json(200, { level });
  }

  if (!who.isAdmin) return error(403, "not_admin", "Only admins can see this.");

  if (path === "/admin/members") {
    if (req.method === "GET") return json(200, { members: await members(deps) });
    if (req.method === "POST") {
      const body = parseBody(req);
      const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
      const allowed = body?.allowed;
      const canary = body?.canary;
      const ok = (v: unknown) => v === undefined || typeof v === "boolean";
      if (!EMAIL.test(email) || !ok(allowed) || !ok(canary) || (allowed === undefined && canary === undefined)) {
        return error(400, "bad_request", "Send { email, allowed } or { email, canary }.");
      }
      let m = typeof allowed === "boolean" ? await deps.store.setAllowed(email, allowed, who.email, now()) : null;
      if (typeof canary === "boolean") m = await deps.store.setCanary(email, canary, who.email, now());
      return json(200, { member: { ...m!, isAdmin: deps.config.adminEmails.has(m!.email) } });
    }
    return error(405, "method_not_allowed", "Use GET or POST.");
  }

  if (path === "/admin/usage" || path === "/admin/metrics") {
    if (req.method !== "GET") return error(405, "method_not_allowed", "Use GET.");
    const days = Math.min(Math.max(Number.parseInt(new URLSearchParams(req.query).get("days") ?? "30", 10) || 30, 1), 366);
    return json(200, path === "/admin/usage" ? await usage(deps, days, now()) : await metricsReport(deps, days, now()));
  }

  // /admin/settings
  if (req.method === "GET") return json(200, await settingsView(deps));
  if (req.method === "PUT") {
    const body = parseBody(req);
    const parsed = parseSettings(body, await deps.store.getSettings(defaultSettings(deps.config)), deps.config.provider);
    if (typeof parsed === "string") return error(400, "bad_request", parsed);
    await deps.store.saveSettings(parsed);
    return json(200, await settingsView(deps));
  }
  return error(405, "method_not_allowed", "Use GET or PUT.");
}

async function session(who: Identity, deps: ApiDeps, now: Date): Promise<SessionResponse> {
  const member = await deps.store.recordLogin(
    { email: who.email, uid: who.uid, displayName: who.displayName, photoURL: who.photoURL },
    now,
  );
  const allowed = who.isAdmin || member.allowed;
  const all = await deps.store.getSettings(defaultSettings(deps.config));
  const settings = allowed ? all : null;
  return {
    email: who.email,
    displayName: who.displayName,
    photoURL: who.photoURL,
    isAdmin: who.isAdmin,
    allowed,
    managed: settings
      ? {
          provider: deps.config.provider,
          routing: settings.routing,
          configured: deps.config.managedAiEnabled && settings.includedAiEnabled,
          dailyRequestLimit: who.isAdmin ? 0 : settings.dailyRequestLimit,
          usedToday: usedToday(member, now),
        }
      : null,
    level: member.level ?? null,
    canary: member.canary,
    features: featuresView(all, { signedIn: true, isAdmin: who.isAdmin, canary: member.canary }),
  };
}

async function members(deps: ApiDeps): Promise<MemberView[]> {
  const list = await deps.store.listMembers();
  // Admins appear even before their first sign-in, so the list always shows who can administer.
  for (const email of deps.config.adminEmails) {
    if (!list.some((m) => m.email === email)) list.push(newMember(email));
  }
  return list
    .map((m) => ({ ...m, isAdmin: deps.config.adminEmails.has(m.email) }))
    .sort((a, b) => (b.lastLoginAt ?? "").localeCompare(a.lastLoginAt ?? "") || a.email.localeCompare(b.email));
}

export interface UsageResponse {
  from: string;
  to: string;
  days: Omit<DailyUsage, "byModel" | "byUser">[];
  totals: { requests: number; errors: number; inputTokens: number; outputTokens: number; searches: number; costUsd: number; unpricedRequests: number; activeUsers: number };
  byModel: { model: string; requests: number; costUsd: number; inputTokens: number; outputTokens: number; searches: number; unpricedRequests: number }[];
  byUser: { email: string; requests: number; costUsd: number }[];
  /**
   * The models behind requests with no estimated cost, and why: no price is set for the model now
   * ("no_price"), or it has one now, so those requests came before it was set or the provider's
   * answer had no token counts ("no_usage"). Older days didn't record the model; their requests
   * are listed under model null.
   */
  unpriced: { model: string | null; requests: number; reason: "no_price" | "no_usage" | "unknown" }[];
  /** Per task and model, over the period: requests and failures, worst first within each task. */
  modelHealth: {
    task: string;
    model: string;
    role: Attempt;
    requests: number;
    failures: number;
    lastError: string | null;
    lastFailureAt: string | null;
  }[];
  recent: Awaited<ReturnType<Store["usageReport"]>>["recent"];
}

async function usage(deps: ApiDeps, numDays: number, now: Date): Promise<UsageResponse> {
  const from = dayOf(new Date(now.getTime() - (numDays - 1) * 86_400_000));
  const report = await deps.store.usageReport(from, 50);
  const byDay = new Map(report.days.map((d) => [d.day, d]));

  const days: DailyUsage[] = [];
  for (let i = numDays - 1; i >= 0; i--) {
    const day = dayOf(new Date(now.getTime() - i * 86_400_000));
    days.push(byDay.get(day) ?? emptyDay(day));
  }

  const byModel = new Map<string, UsageResponse["byModel"][number]>();
  const byUser = new Map<string, UsageResponse["byUser"][number]>();
  const health = new Map<string, UsageResponse["modelHealth"][number]>();
  let unattributedUnpriced = 0;
  for (const d of days) {
    let attributed = 0;
    for (const [model, m] of Object.entries(d.byModel ?? {})) {
      const t = byModel.get(model) ?? { model, requests: 0, costUsd: 0, inputTokens: 0, outputTokens: 0, searches: 0, unpricedRequests: 0 };
      attributed += m.unpricedRequests ?? 0;
      byModel.set(model, {
        model,
        requests: t.requests + (m.requests ?? 0),
        costUsd: t.costUsd + (m.costUsd ?? 0),
        inputTokens: t.inputTokens + (m.inputTokens ?? 0),
        outputTokens: t.outputTokens + (m.outputTokens ?? 0),
        searches: t.searches + (m.searches ?? 0),
        unpricedRequests: t.unpricedRequests + (m.unpricedRequests ?? 0),
      });
    }
    unattributedUnpriced += Math.max(0, (d.unpricedRequests ?? 0) - attributed);
    for (const [task, models] of Object.entries(d.byTask ?? {})) {
      for (const [model, h] of Object.entries(models)) {
        const key = `${task}|${model}`;
        const t = health.get(key) ?? { task, model, role: h.role ?? "primary", requests: 0, failures: 0, lastError: null, lastFailureAt: null };
        const later = (h.lastFailureAt ?? "") > (t.lastFailureAt ?? "");
        health.set(key, {
          ...t,
          role: h.role ?? t.role,
          requests: t.requests + (h.requests ?? 0),
          failures: t.failures + (h.failures ?? 0),
          lastError: later ? (h.lastError ?? null) : t.lastError,
          lastFailureAt: later ? (h.lastFailureAt ?? null) : t.lastFailureAt,
        });
      }
    }
    for (const [email, u] of Object.entries(d.byUser ?? {})) {
      const t = byUser.get(email) ?? { email, requests: 0, costUsd: 0 };
      byUser.set(email, { email, requests: t.requests + (u.requests ?? 0), costUsd: t.costUsd + (u.costUsd ?? 0) });
    }
  }

  const prices = (await deps.store.getSettings(defaultSettings(deps.config))).prices;
  const unpriced: UsageResponse["unpriced"] = [...byModel.values()]
    .filter((m) => m.unpricedRequests > 0)
    .map((m) => ({ model: m.model, requests: m.unpricedRequests, reason: priceFor(m.model, prices) ? ("no_usage" as const) : ("no_price" as const) }));
  if (unattributedUnpriced > 0) {
    // Days before the model was recorded: name the models used then that have no price now.
    const suspects = [...byModel.values()].filter((m) => m.unpricedRequests === 0 && !priceFor(m.model, prices));
    if (suspects.length === 1) unpriced.push({ model: suspects[0]!.model, requests: unattributedUnpriced, reason: "no_price" });
    else unpriced.push({ model: null, requests: unattributedUnpriced, reason: "unknown" });
  }
  const order = (task: string) => (TASK_IDS as readonly string[]).indexOf(task);
  const roles: Attempt[] = ["primary", "fallback", "global"];

  const sum = (k: "requests" | "errors" | "inputTokens" | "outputTokens" | "searches" | "costUsd" | "unpricedRequests") =>
    days.reduce((acc, d) => acc + (d[k] ?? 0), 0);
  return {
    from,
    to: dayOf(now),
    days: days.map(({ byModel: _m, byUser: _u, ...rest }) => rest),
    totals: {
      requests: sum("requests"),
      errors: sum("errors"),
      inputTokens: sum("inputTokens"),
      outputTokens: sum("outputTokens"),
      searches: sum("searches"),
      costUsd: sum("costUsd"),
      unpricedRequests: sum("unpricedRequests"),
      activeUsers: byUser.size,
    },
    byModel: [...byModel.values()].sort((a, b) => b.costUsd - a.costUsd || b.requests - a.requests),
    byUser: [...byUser.values()].sort((a, b) => b.costUsd - a.costUsd || b.requests - a.requests),
    unpriced,
    modelHealth: [...health.values()].sort((a, b) => order(a.task) - order(b.task) || roles.indexOf(a.role) - roles.indexOf(b.role) || b.failures - a.failures),
    recent: report.recent,
  };
}

async function settingsView(deps: ApiDeps) {
  const settings = await deps.store.getSettings(defaultSettings(deps.config));
  return {
    settings,
    defaultPrices: DEFAULT_PRICES,
    defaultSizeLimits: DEFAULT_SIZE_LIMITS,
    defaultSpendLimits: DEFAULT_SPEND_LIMITS,
    defaultFollowUpLimits: DEFAULT_FOLLOW_UP_LIMITS,
    unpricedRequestUsd: UNPRICED_REQUEST_USD,
    defaultRouting: deps.config.defaultRouting,
    /** Models named in the routing that no price covers. */
    unpricedModels: routingModels(settings.routing).filter((m) => !priceFor(m, settings.prices)),
    managed: {
      provider: deps.config.provider,
      /** Whether the deployment has the key (MANAGED_AI_ENABLED); settings.includedAiEnabled is the admin's switch. */
      deployed: deps.config.managedAiEnabled,
      configured: deps.config.managedAiEnabled && settings.includedAiEnabled,
    },
  };
}

/** Allowed ranges. The image floor stays well above a normal photo (the app sends at most 1024 px JPEGs). */
const SIZE_RANGES: [keyof typeof DEFAULT_SIZE_LIMITS, number, number][] = [
  ["maxImagesPerRequest", 1, 10],
  ["maxImageKB", 500, 7 * 1024],
  ["maxRequestKB", 1024, MAX_BODY_BYTES / 1024],
];

function parseSettings(body: Record<string, unknown> | null, current: AppSettings, provider: ServerConfig["provider"]): AppSettings | string {
  const limit = body?.dailyRequestLimit;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 0 || limit > 100_000) {
    return "dailyRequestLimit must be a whole number from 0 (no limit) to 100000.";
  }
  const prices = body?.prices;
  if (!prices || typeof prices !== "object" || Array.isArray(prices)) return "prices must be an object keyed by model name.";
  const out: Record<string, Price> = {};
  const entries = Object.entries(prices as Record<string, unknown>);
  if (entries.length > 100) return "Too many prices.";
  for (const [model, price] of entries) {
    if (!/^[\w.-]{1,100}$/.test(model)) return `Invalid model name: ${model.slice(0, 100)}`;
    if (!isPrice(price)) return `Invalid price for ${model}.`;
    const { input, output, cachedInput, perSearch } = price;
    out[model] = { input, output, ...(cachedInput !== undefined ? { cachedInput } : {}), ...(perSearch !== undefined ? { perSearch } : {}) };
  }
  // Size limits: older admin pages don't send them, so a missing one keeps its default.
  const sizes = { ...DEFAULT_SIZE_LIMITS } as Record<keyof typeof DEFAULT_SIZE_LIMITS, number>;
  for (const [key, min, max] of SIZE_RANGES) {
    const v = body?.[key] ?? DEFAULT_SIZE_LIMITS[key];
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) return `${key} must be a whole number from ${min} to ${max}.`;
    sizes[key] = v;
  }
  // Spending limits in USD; missing ones (older admin pages) keep their defaults.
  const spend = { ...DEFAULT_SPEND_LIMITS } as Record<keyof typeof DEFAULT_SPEND_LIMITS, number>;
  for (const key of Object.keys(DEFAULT_SPEND_LIMITS) as (keyof typeof DEFAULT_SPEND_LIMITS)[]) {
    const v = body?.[key] ?? DEFAULT_SPEND_LIMITS[key];
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 10_000) return `${key} must be an amount from 0 (no limit) to 10000.`;
    spend[key] = v;
  }
  // Older admin pages send neither of these: they keep their current values.
  const includedAiEnabled = body?.includedAiEnabled ?? current.includedAiEnabled;
  if (typeof includedAiEnabled !== "boolean") return "includedAiEnabled must be true or false.";
  const routing = body?.routing === undefined ? current.routing : parseRouting(body.routing, provider, current.routing);
  if (typeof routing === "string") return routing;
  // Features and follow-up limits: older admin pages don't send them, so they keep their current values.
  const features = { ...current.features };
  const sentFeatures = body?.features;
  if (sentFeatures !== undefined && (!sentFeatures || typeof sentFeatures !== "object" || Array.isArray(sentFeatures))) return "features must be an object.";
  for (const f of FEATURE_IDS) {
    const v = (sentFeatures as Record<string, unknown> | undefined)?.[f];
    if (v === undefined) continue;
    if (!isFeatureScope(v)) return `features.${f} must be off, admins, canary or all.`;
    features[f] = v;
  }
  const followUps = {} as Record<keyof typeof DEFAULT_FOLLOW_UP_LIMITS, number>;
  for (const [key, min, max] of FOLLOW_UP_RANGES) {
    const v = body?.[key] ?? current[key];
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) return `${key} must be a whole number from ${min} to ${max}.`;
    followUps[key] = v;
  }
  return { dailyRequestLimit: limit, prices: out, ...sizes, ...spend, includedAiEnabled, routing, features, ...followUps };
}
