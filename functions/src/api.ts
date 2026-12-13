import { DEFAULT_SIZE_LIMITS, DEFAULT_SPEND_LIMITS, MAX_BODY_BYTES, defaultSettings } from "./aiProxy.js";
import type { ServerConfig } from "./config.js";
import { handleGuides } from "./guides.js";
import { error, identify, isResult, json, parseBody, type HttpRequest, type HttpResult, type Identity, type VerifyIdToken } from "./http.js";
import { dayOf, emptyDay, newMember, usedToday, type AppSettings, type DailyUsage, type Member, type Store } from "./store.js";
import { DEFAULT_PRICES, isPrice, UNPRICED_REQUEST_USD, type Price } from "./usage.js";

/**
 * Same-origin JSON API behind the Hosting rewrite /api/** (paths may arrive with or without /api):
 *   POST /api/session            record a sign-in; returns access and the included-AI settings
 *   GET  /api/admin/members      everyone who has signed in or been added
 *   POST /api/admin/members      { email, allowed } grant or remove access (adds the email if new)
 *   GET  /api/admin/usage?days=N usage and estimated cost for the last N days
 *   GET  /api/admin/settings     daily limit, prices and the included-AI configuration
 *   PUT  /api/admin/settings     { dailyRequestLimit, prices, maxImagesPerRequest, maxImageKB, maxRequestKB,
 *                                  dailySpendLimitUsd, monthlySpendLimitUsd, useDecisionModel }
 *   /api/guides/**               saved guides and history (see guides.ts)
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
    model: string;
    reviewModel: string;
    /** Gemini's Decisions API model for fast mode; null for other providers. */
    decisionModel: string | null;
    configured: boolean;
    dailyRequestLimit: number;
    usedToday: number;
  } | null;
}

export type MemberView = Member & { isAdmin: boolean };

const EMAIL = /^[^\s@/]{1,64}@[^\s@/]{1,255}\.[a-z]{2,}$/i;

export async function handleApi(req: HttpRequest, deps: ApiDeps): Promise<HttpResult> {
  const now = deps.now ?? (() => new Date());
  const path = req.path.replace(/^\/api(?=\/)/, "").replace(/\/+$/, "");
  if (path === "/guides" || path.startsWith("/guides/")) return handleGuides(req, path, { ...deps, now });
  const known = ["/session", "/admin/members", "/admin/usage", "/admin/settings"];
  if (!known.includes(path)) return error(404, "not_found", "Not found.");

  const who = await identify(req.headers, deps.verify, deps.config);
  if (isResult(who)) return who;

  if (path === "/session") {
    if (req.method !== "POST") return error(405, "method_not_allowed", "Use POST.");
    return json(200, await session(who, deps, now()));
  }

  if (!who.isAdmin) return error(403, "not_admin", "Only admins can see this.");

  if (path === "/admin/members") {
    if (req.method === "GET") return json(200, { members: await members(deps) });
    if (req.method === "POST") {
      const body = parseBody(req);
      const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
      if (!EMAIL.test(email) || typeof body?.allowed !== "boolean") return error(400, "bad_request", "Send { email, allowed }.");
      const m = await deps.store.setAllowed(email, body.allowed, who.email, now());
      return json(200, { member: { ...m, isAdmin: deps.config.adminEmails.has(m.email) } });
    }
    return error(405, "method_not_allowed", "Use GET or POST.");
  }

  if (path === "/admin/usage") {
    if (req.method !== "GET") return error(405, "method_not_allowed", "Use GET.");
    const days = Math.min(Math.max(Number.parseInt(new URLSearchParams(req.query).get("days") ?? "30", 10) || 30, 1), 366);
    return json(200, await usage(deps, days, now()));
  }

  // /admin/settings
  if (req.method === "GET") return json(200, await settingsView(deps));
  if (req.method === "PUT") {
    const body = parseBody(req);
    const parsed = parseSettings(body);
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
  const settings = allowed ? await deps.store.getSettings(defaultSettings(deps.config)) : null;
  return {
    email: who.email,
    displayName: who.displayName,
    photoURL: who.photoURL,
    isAdmin: who.isAdmin,
    allowed,
    managed: settings
      ? {
          provider: deps.config.provider,
          model: deps.config.model,
          reviewModel: deps.config.reviewModel,
          // Null when an admin turned it off, so fast mode searches with the identify model instead.
          decisionModel: settings.useDecisionModel ? deps.config.decisionModel : null,
          configured: deps.config.managedAiEnabled,
          dailyRequestLimit: who.isAdmin ? 0 : settings.dailyRequestLimit,
          usedToday: usedToday(member, now),
        }
      : null,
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
  byModel: { model: string; requests: number; costUsd: number; inputTokens: number; outputTokens: number; searches: number }[];
  byUser: { email: string; requests: number; costUsd: number }[];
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
  for (const d of days) {
    for (const [model, m] of Object.entries(d.byModel ?? {})) {
      const t = byModel.get(model) ?? { model, requests: 0, costUsd: 0, inputTokens: 0, outputTokens: 0, searches: 0 };
      byModel.set(model, {
        model,
        requests: t.requests + (m.requests ?? 0),
        costUsd: t.costUsd + (m.costUsd ?? 0),
        inputTokens: t.inputTokens + (m.inputTokens ?? 0),
        outputTokens: t.outputTokens + (m.outputTokens ?? 0),
        searches: t.searches + (m.searches ?? 0),
      });
    }
    for (const [email, u] of Object.entries(d.byUser ?? {})) {
      const t = byUser.get(email) ?? { email, requests: 0, costUsd: 0 };
      byUser.set(email, { email, requests: t.requests + (u.requests ?? 0), costUsd: t.costUsd + (u.costUsd ?? 0) });
    }
  }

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
    unpricedRequestUsd: UNPRICED_REQUEST_USD,
    managed: {
      provider: deps.config.provider,
      model: deps.config.model,
      reviewModel: deps.config.reviewModel,
      decisionModel: deps.config.decisionModel,
      configured: deps.config.managedAiEnabled,
    },
  };
}

/** Allowed ranges. The image floor stays well above a normal photo (the app sends at most 1024 px JPEGs). */
const SIZE_RANGES: [keyof typeof DEFAULT_SIZE_LIMITS, number, number][] = [
  ["maxImagesPerRequest", 1, 10],
  ["maxImageKB", 500, 7 * 1024],
  ["maxRequestKB", 1024, MAX_BODY_BYTES / 1024],
];

function parseSettings(body: Record<string, unknown> | null): AppSettings | string {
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
  // On unless switched off; older admin pages don't send it.
  const useDecisionModel = body?.useDecisionModel ?? true;
  if (typeof useDecisionModel !== "boolean") return "useDecisionModel must be true or false.";
  return { dailyRequestLimit: limit, prices: out, ...sizes, ...spend, useDecisionModel };
}
