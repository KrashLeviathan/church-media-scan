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
    expect(res.body).toEqual({ email: "alice@example.com", displayName: "Alice", photoURL: "https://lh3.example/a.png", isAdmin: false, allowed: false, managed: null });
    await call("POST", "/api/session", ALICE);
    expect(await store.getMember("alice@example.com")).toMatchObject({ loginCount: 2, firstLoginAt: NOW.toISOString(), allowed: false });
  });

  it("gives admins access and the included-AI settings", async () => {
    const res = await call("POST", "/session", ADMIN);
    expect(res.body).toMatchObject({
      isAdmin: true,
      allowed: true,
      managed: { provider: "gemini", model: "gemini-3.5-flash-lite", reviewModel: "gemini-3.8-flash", configured: true, dailyRequestLimit: 0 },
    });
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
  });

  it("reports the included AI as off when MANAGED_AI_ENABLED isn't true", async () => {
    deps = { ...deps, config: loadConfig({ ADMIN_EMAILS: "admin@example.com", MANAGED_AI_PROVIDER: "gemini" }) };
    expect((await call("POST", "/api/session", ADMIN)).body.managed.configured).toBe(false);
    expect((await call("GET", "/api/admin/settings", ADMIN)).body.managed.configured).toBe(false);
  });

  it("reads and validates settings", async () => {
    const res = await call("GET", "/api/admin/settings", ADMIN);
    expect(res.body.settings.dailyRequestLimit).toBe(60);
    expect(res.body.managed).toEqual({ provider: "gemini", model: "gemini-3.5-flash-lite", reviewModel: "gemini-3.8-flash", decisionModel: "gemini-decision-1", configured: true });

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
      useDecisionModel: true,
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

    // Fast mode's decisions model can be switched off; the session then offers none, so the app searches instead.
    expect((await call("POST", "/session", ADMIN)).body.managed.decisionModel).toBe("gemini-decision-1");
    const off = await call("PUT", "/api/admin/settings", ADMIN, { dailyRequestLimit: 30, prices: {}, useDecisionModel: false });
    expect(off.body.settings.useDecisionModel).toBe(false);
    expect(off.body.managed.decisionModel).toBe("gemini-decision-1");
    expect((await call("POST", "/session", ADMIN)).body.managed.decisionModel).toBeNull();
    expect((await call("PUT", "/api/admin/settings", ADMIN, { dailyRequestLimit: 5, prices: {}, useDecisionModel: "no" })).status).toBe(400);

    expect((await call("PUT", "/api/admin/settings", ADMIN, { dailyRequestLimit: -1, prices: {} })).status).toBe(400);
    expect((await call("PUT", "/api/admin/settings", ADMIN, { dailyRequestLimit: 5, prices: { x: { input: "1", output: 1 } } })).status).toBe(400);
    expect((await call("PUT", "/api/admin/settings", ADMIN, { dailyRequestLimit: 5, prices: { "bad name!": { input: 1, output: 1 } } })).status).toBe(400);
  });

  it("404s unknown paths", async () => {
    expect((await call("GET", "/api/admin/nope", ADMIN)).status).toBe(404);
  });
});
