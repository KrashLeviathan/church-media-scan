import { beforeEach, describe, expect, it } from "vitest";
import { handleApi, type ApiDeps } from "./api.js";
import { loadConfig } from "./config.js";
import type { DecodedToken, HttpRequest } from "./http.js";
import { MemoryStore } from "./store.js";

const NOW = new Date("2026-12-12T15:00:00Z");
const TOKENS: Record<string, DecodedToken> = {
  "token-admin-xxxxxxxxxxxxxxxx": { uid: "u0", email: "admin@example.com", email_verified: true, name: "Admin", firebase: { sign_in_provider: "google.com" } },
  "token-alice-xxxxxxxxxxxxxxxx": { uid: "u1", email: "Alice@Example.com", email_verified: true, name: "Alice", picture: "https://lh3.example/a.png", firebase: { sign_in_provider: "google.com" } },
  "token-unverified-xxxxxxxxxxx": { uid: "u2", email: "eve@example.com", email_verified: false, firebase: { sign_in_provider: "google.com" } },
};

let store: MemoryStore;
let deps: ApiDeps;

function call(method: string, path: string, token?: string, body?: unknown, query = ""): Promise<{ status: number; body: any }> {
  const req: HttpRequest = {
    method,
    path,
    query,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    rawBody: body === undefined ? undefined : Buffer.from(JSON.stringify(body)),
  };
  return handleApi(req, deps).then((r) => ({ status: r.status, body: JSON.parse(r.body) }));
}

const ADMIN = "token-admin-xxxxxxxxxxxxxxxx";
const ALICE = "token-alice-xxxxxxxxxxxxxxxx";

beforeEach(() => {
  store = new MemoryStore();
  deps = {
    config: loadConfig({ ADMIN_EMAILS: "admin@example.com", MANAGED_AI_PROVIDER: "gemini", MANAGED_AI_ENABLED: "true" }),
    store,
    verify: async (t) => {
      if (!TOKENS[t]) throw new Error("bad token");
      return TOKENS[t]!;
    },
    now: () => NOW,
  };
});

describe("session", () => {
  it("records every sign-in and starts people without access", async () => {
    const res = await call("POST", "/api/session", ALICE);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ email: "alice@example.com", displayName: "Alice", photoURL: "https://lh3.example/a.png", isAdmin: false, allowed: false, managed: null, level: null });
    await call("POST", "/api/session", ALICE);
    expect(await store.getMember("alice@example.com")).toMatchObject({ loginCount: 2, firstLoginAt: NOW.toISOString(), allowed: false });
  });

  it("gives admins access and the included-AI settings", async () => {
    const res = await call("POST", "/session", ADMIN);
    expect(res.body).toMatchObject({
      isAdmin: true,
      allowed: true,
      managed: { provider: "gemini", configured: true, dailyRequestLimit: 0 },
    });
    expect(res.body.managed.routing.tasks["quick1.decide"]).toEqual({ model: "gemini-decision-1", fallback: "" });
    expect(res.body.managed.routing.tasks["quick2.check"].model).toBe("gemini-3-flash-preview");
    expect(res.body.managed.routing.tasks["full4.review"].model).toBe("gemini-3.8-flash");
  });

  it("remembers the slider stop a person last chose, for their other devices", async () => {
    await call("POST", "/api/session", ALICE);
    expect((await call("PUT", "/api/prefs", ALICE, { level: 2 })).body).toEqual({ level: 2 });
    expect((await call("POST", "/api/session", ALICE)).body.level).toBe(2);
    expect((await call("PUT", "/api/prefs", ALICE, { level: 3 })).status).toBe(200);
    expect((await call("POST", "/api/session", ALICE)).body.level).toBe(3);
    // Other people's stay their own; anything but a stop from 1 to 4 is refused.
    expect((await call("POST", "/api/session", ADMIN)).body.level).toBeNull();
    for (const level of [0, 5, "2", null]) expect((await call("PUT", "/api/prefs", ALICE, { level })).status).toBe(400);
    expect((await call("POST", "/api/prefs", ALICE, { level: 1 })).status).toBe(405);
    expect((await call("PUT", "/api/prefs", undefined, { level: 1 })).status).toBe(401);
    expect((await store.getMember("alice@example.com"))?.level).toBe(3);
  });

  it("rejects missing, bad and unverified tokens", async () => {
    expect((await call("POST", "/api/session")).status).toBe(401);
    expect((await call("POST", "/api/session", "token-nobody-xxxxxxxxxxxxxx")).status).toBe(401);
    expect((await call("POST", "/api/session", "token-unverified-xxxxxxxxxxx")).status).toBe(403);
  });
});

describe("admin", () => {
  it("is admin-only", async () => {
    await call("POST", "/api/session", ALICE);
    for (const [m, p] of [["GET", "/api/admin/members"], ["GET", "/api/admin/usage"], ["GET", "/api/admin/settings"]]) {
      expect((await call(m!, p!, ALICE)).status).toBe(403);
    }
    expect((await call("POST", "/api/admin/members", ALICE, { email: "alice@example.com", allowed: true })).status).toBe(403);
    expect((await store.getMember("alice@example.com"))!.allowed).toBe(false);
  });

  it("lists members (admins included even before they sign in) and toggles access", async () => {
    await call("POST", "/api/session", ALICE);
    let list = await call("GET", "/api/admin/members", ADMIN);
    expect(list.body.members.map((m: { email: string; isAdmin: boolean }) => [m.email, m.isAdmin])).toEqual([
      ["alice@example.com", false],
      ["admin@example.com", true],
    ]);

    const grant = await call("POST", "/api/admin/members", ADMIN, { email: "alice@example.com", allowed: true });
    expect(grant.body.member).toMatchObject({ email: "alice@example.com", allowed: true, allowedChangedBy: "admin@example.com" });
    expect((await call("POST", "/api/session", ALICE)).body).toMatchObject({ allowed: true, managed: { dailyRequestLimit: 60, usedToday: 0 } });

    // Pre-approve someone who hasn't signed in yet.
    await call("POST", "/api/admin/members", ADMIN, { email: " New.Person@Example.com ", allowed: true });
    list = await call("GET", "/api/admin/members", ADMIN);
    expect(list.body.members.find((m: { email: string }) => m.email === "new.person@example.com")).toMatchObject({ allowed: true, lastLoginAt: null });

    expect((await call("POST", "/api/admin/members", ADMIN, { email: "not-an-email", allowed: true })).status).toBe(400);
    expect((await call("POST", "/api/admin/members", ADMIN, { email: "a@b.com" })).status).toBe(400);
  });

  it("reports usage by day, model and person", async () => {
    const base = { provider: "gemini", status: 200, cachedInputTokens: 0, durationMs: 1000 };
    await store.recordUsage({ ...base, at: "2026-12-12T10:00:00Z", email: "alice@example.com", model: "gemini-3.8-flash", inputTokens: 1000, outputTokens: 100, searches: 2, costUsd: 0.05 });
    await store.recordUsage({ ...base, at: "2026-12-11T10:00:00Z", email: "bob@example.com", model: "gemini-3.5-flash-lite", inputTokens: 500, outputTokens: 50, searches: 0, costUsd: null });
    await store.recordUsage({ ...base, at: "2026-11-01T10:00:00Z", email: "old@example.com", model: "gemini-3.8-flash", inputTokens: 9, outputTokens: 9, searches: 9, costUsd: 9 });

    const res = await call("GET", "/api/admin/usage", ADMIN, undefined, "days=7");
    expect(res.status).toBe(200);
    expect(res.body.days).toHaveLength(7);
    expect(res.body.days.at(-1)).toMatchObject({ day: "2026-12-12", requests: 1, costUsd: 0.05 });
    expect(res.body.totals).toMatchObject({ requests: 2, inputTokens: 1500, searches: 2, costUsd: 0.05, unpricedRequests: 1, activeUsers: 2 });
    expect(res.body.byModel.map((m: { model: string }) => m.model)).toEqual(["gemini-3.8-flash", "gemini-3.5-flash-lite"]);
    expect(res.body.byUser).toEqual([
      { email: "alice@example.com", requests: 1, costUsd: 0.05 },
      { email: "bob@example.com", requests: 1, costUsd: 0 },
    ]);
    expect(res.body.recent).toHaveLength(3);
    // The model behind the request with no cost is named, with the reason.
    expect(res.body.unpriced).toEqual([{ model: "gemini-3.5-flash-lite", requests: 1, reason: "no_usage" }]);
  });

  it("names unpriced models and reports how each task's models are doing", async () => {
    const base = { provider: "gemini", cachedInputTokens: 0, durationMs: 1000, inputTokens: 10, outputTokens: 0, searches: 0, email: "a@example.com" };
    await store.recordUsage({ ...base, at: "2026-12-12T09:00:00Z", status: 200, model: "mystery-model", costUsd: null, task: "quick1.identify", attempt: "primary" });
    // quick2's model is gone (404); its fallback answers, but in the wrong shape, so the global fallback is tried.
    await store.recordUsage({ ...base, at: "2026-12-12T10:00:00Z", status: 404, model: "gemini-3-flash-preview", costUsd: 0, task: "quick2.check", attempt: "primary" });
    await store.recordUsage({ ...base, at: "2026-12-12T10:00:01Z", status: 200, model: "gemini-3.5-flash-lite", costUsd: 0.001, task: "quick2.check", attempt: "fallback" });
    await store.recordUsage({
      ...base, at: "2026-12-12T10:00:02Z", status: 200, model: "gemini-3.1-flash-lite", costUsd: 0.001, task: "quick2.check", attempt: "global",
      priorFailure: { model: "gemini-3.5-flash-lite", reason: "Answer not in the expected shape" },
    });
    const res = await call("GET", "/api/admin/usage", ADMIN, undefined, "days=7");
    expect(res.body.unpriced).toEqual([{ model: "mystery-model", requests: 1, reason: "no_price" }]);
    expect(res.body.modelHealth).toEqual([
      { task: "quick1.identify", model: "mystery-model", role: "primary", requests: 1, failures: 0, lastError: null, lastFailureAt: null },
      { task: "quick2.check", model: "gemini-3-flash-preview", role: "primary", requests: 1, failures: 1, lastError: "HTTP 404", lastFailureAt: "2026-12-12T10:00:00Z" },
      { task: "quick2.check", model: "gemini-3.5-flash-lite", role: "fallback", requests: 1, failures: 1, lastError: "Answer not in the expected shape", lastFailureAt: "2026-12-12T10:00:02Z" },
      { task: "quick2.check", model: "gemini-3.1-flash-lite", role: "global", requests: 1, failures: 0, lastError: null, lastFailureAt: null },
    ]);
  });

  it("reports the included AI as off when MANAGED_AI_ENABLED isn't true", async () => {
    deps = { ...deps, config: loadConfig({ ADMIN_EMAILS: "admin@example.com", MANAGED_AI_PROVIDER: "gemini" }) };
    expect((await call("POST", "/api/session", ADMIN)).body.managed.configured).toBe(false);
    expect((await call("GET", "/api/admin/settings", ADMIN)).body.managed.configured).toBe(false);
  });

  it("reads and validates settings", async () => {
    const res = await call("GET", "/api/admin/settings", ADMIN);
    expect(res.body.settings.dailyRequestLimit).toBe(60);
    expect(res.body.managed).toEqual({ provider: "gemini", deployed: true, configured: true });
    expect(res.body.unpricedModels).toEqual([]);

    const saved = await call("PUT", "/api/admin/settings", ADMIN, { dailyRequestLimit: 30, prices: { "gemini-3.8-flash": { input: 0.3, output: 2.5, perSearch: 0.035 } } });
    expect(saved.status).toBe(200);
    // Size and spending limits not sent keep their defaults.
    expect(saved.body.settings).toEqual({
      dailyRequestLimit: 30,
      prices: { "gemini-3.8-flash": { input: 0.3, output: 2.5, perSearch: 0.035 } },
      maxImagesPerRequest: 1,
      maxImageKB: 1500,
      maxRequestKB: 4096,
      dailySpendLimitUsd: 0.5,
      monthlySpendLimitUsd: 5,
      includedAiEnabled: true,
      routing: deps.config.defaultRouting,
    });
    expect(res.body.defaultSpendLimits).toEqual({ dailySpendLimitUsd: 0.5, monthlySpendLimitUsd: 5 });
    expect(res.body.defaultSizeLimits).toEqual({ maxImagesPerRequest: 1, maxImageKB: 1500, maxRequestKB: 4096 });

    const sized = await call("PUT", "/api/admin/settings", ADMIN, { dailyRequestLimit: 30, prices: {}, maxImagesPerRequest: 2, maxImageKB: 800, maxRequestKB: 2048 });
    expect(sized.body.settings).toMatchObject({ maxImagesPerRequest: 2, maxImageKB: 800, maxRequestKB: 2048 });
    for (const bad of [{ maxImagesPerRequest: 0 }, { maxImageKB: 100 }, { maxRequestKB: 20_000 }, { maxImageKB: 1.5 }, { maxRequestKB: "2048" }]) {
      expect((await call("PUT", "/api/admin/settings", ADMIN, { dailyRequestLimit: 5, prices: {}, ...bad })).status, JSON.stringify(bad)).toBe(400);
    }

    const spend = await call("PUT", "/api/admin/settings", ADMIN, { dailyRequestLimit: 30, prices: {}, dailySpendLimitUsd: 1.25, monthlySpendLimitUsd: 0 });
    expect(spend.body.settings).toMatchObject({ dailySpendLimitUsd: 1.25, monthlySpendLimitUsd: 0 });
    for (const bad of [{ dailySpendLimitUsd: -0.01 }, { monthlySpendLimitUsd: "5" }, { dailySpendLimitUsd: 10_001 }]) {
      expect((await call("PUT", "/api/admin/settings", ADMIN, { dailyRequestLimit: 5, prices: {}, ...bad })).status, JSON.stringify(bad)).toBe(400);
    }

    // The admin's switch turns the included AI off for everyone; the deployment still has its key.
    const off = await call("PUT", "/api/admin/settings", ADMIN, { dailyRequestLimit: 30, prices: {}, includedAiEnabled: false });
    expect(off.body.settings.includedAiEnabled).toBe(false);
    expect(off.body.managed).toEqual({ provider: "gemini", deployed: true, configured: false });
    expect((await call("POST", "/session", ADMIN)).body.managed.configured).toBe(false);
    expect((await call("PUT", "/api/admin/settings", ADMIN, { dailyRequestLimit: 5, prices: {}, includedAiEnabled: "no" })).status).toBe(400);

    // Models for each task: saved, cleaned up, and checked.
    const routing = structuredClone(deps.config.defaultRouting);
    routing.tasks["quick2.check"] = { model: " gemini-4-neon ", fallback: "" };
    routing.globalFallback = "";
    const routed = await call("PUT", "/api/admin/settings", ADMIN, { dailyRequestLimit: 30, prices: {}, routing });
    expect(routed.body.settings.routing.tasks["quick2.check"]).toEqual({ model: "gemini-4-neon", fallback: "" });
    expect(routed.body.settings.routing.globalFallback).toBe("");
    expect((await call("POST", "/session", ADMIN)).body.managed.routing.tasks["quick2.check"].model).toBe("gemini-4-neon");
    // Settings sent without routing (an older admin page) keep it.
    expect((await call("PUT", "/api/admin/settings", ADMIN, { dailyRequestLimit: 30, prices: {} })).body.settings.routing.tasks["quick2.check"].model).toBe("gemini-4-neon");
    for (const bad of [
      { ...routing, tasks: { ...routing.tasks, "full4.review": { model: "", fallback: "" } } },
      { ...routing, tasks: { ...routing.tasks, "quick1.decide": { model: "", fallback: "" } } },
      { ...routing, tasks: { ...routing.tasks, "full3.identify": { model: "bad name!", fallback: "" } } },
      { ...routing, globalFallback: 5 },
    ]) {
      expect((await call("PUT", "/api/admin/settings", ADMIN, { dailyRequestLimit: 5, prices: {}, routing: bad })).status).toBe(400);
    }

    expect((await call("PUT", "/api/admin/settings", ADMIN, { dailyRequestLimit: -1, prices: {} })).status).toBe(400);
    expect((await call("PUT", "/api/admin/settings", ADMIN, { dailyRequestLimit: 5, prices: { x: { input: "1", output: 1 } } })).status).toBe(400);
    expect((await call("PUT", "/api/admin/settings", ADMIN, { dailyRequestLimit: 5, prices: { "bad name!": { input: 1, output: 1 } } })).status).toBe(400);
  });

  it("404s unknown paths", async () => {
    expect((await call("GET", "/api/admin/nope", ADMIN)).status).toBe(404);
  });
});
