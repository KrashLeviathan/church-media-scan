import { beforeEach, describe, expect, it } from "vitest";
import { handleApi, type ApiDeps } from "./api.js";
import { loadConfig } from "./config.js";
import { OWNER_DAILY_FEEDBACK } from "./guides.js";
import type { DecodedToken, HttpRequest } from "./http.js";
import { MemoryStore } from "./store.js";

const NOW = new Date("2026-12-12T15:00:00Z");
const ADMIN = "token-admin-xxxxxxxxxxxxxxxx";
const ALICE = "token-alice-xxxxxxxxxxxxxxxx";
const TOKENS: Record<string, DecodedToken> = {
  [ADMIN]: { uid: "u0", email: "admin@example.com", email_verified: true, firebase: { sign_in_provider: "google.com" } },
  [ALICE]: { uid: "u1", email: "alice@example.com", email_verified: true, firebase: { sign_in_provider: "google.com" } },
};
const GUEST = "g".repeat(43);

let store: MemoryStore;
let deps: ApiDeps;

type Who = { token?: string; guest?: string };

function call(method: string, path: string, who: Who = {}, body?: unknown, query = ""): Promise<{ status: number; body: any }> {
  const headers: HttpRequest["headers"] = {};
  if (who.token) headers.authorization = `Bearer ${who.token}`;
  if (who.guest) headers["x-guest-key"] = who.guest;
  const req: HttpRequest = { method, path, query, headers, rawBody: body === undefined ? undefined : Buffer.from(JSON.stringify(body)) };
  return handleApi(req, deps).then((r) => ({ status: r.status, body: JSON.parse(r.body) }));
}

beforeEach(() => {
  store = new MemoryStore();
  deps = {
    config: loadConfig({ ADMIN_EMAILS: "admin@example.com", MANAGED_AI_PROVIDER: "gemini", MANAGED_AI_ENABLED: "true", GCLOUD_PROJECT: "demo-project" }),
    store,
    verify: async (t) => {
      if (!TOKENS[t]) throw new Error("bad token");
      return TOKENS[t]!;
    },
    now: () => NOW,
  };
});

const timing = (over: Record<string, unknown> = {}) => ({ phase: "guide", level: 4, via: "own", provider: "gemini", outcome: "ok", durationMs: 42_000, ...over });

describe("scan timings", () => {
  it("records a guest's or a signed-in person's scan times without saying who", async () => {
    expect((await call("POST", "/api/metrics/scan", { guest: GUEST }, timing())).status).toBe(200);
    expect((await call("POST", "/api/metrics/scan", { token: ALICE }, timing({ via: "included", durationMs: 30_000 }))).status).toBe(200);
    expect((await call("POST", "/api/metrics/scan", { guest: GUEST }, timing({ outcome: "error", durationMs: 5000 }))).status).toBe(200);
    const [day] = await store.scanReport("2026-12-01");
    expect(Object.keys(day!.phases).sort()).toEqual(["guide|4|included|gemini", "guide|4|own|gemini"]);
    expect(day!.phases["guide|4|own|gemini"]).toMatchObject({ ok: 1, error: 1, cancelled: 0, latency: { count: 1, totalMs: 42_000 } });
    expect(JSON.stringify(day)).not.toContain("alice");
  });

  it("refuses anonymous callers and anything that isn't a known phase, stop and outcome", async () => {
    expect((await call("POST", "/api/metrics/scan", {}, timing())).status).toBe(401);
    for (const bad of [{ phase: "x" }, { phase: "quick", level: 4 }, { phase: "identify", level: 1 }, { via: "theirs" }, { provider: "x" }, { outcome: "maybe" }, { durationMs: -1 }, { durationMs: 16 * 60_000 }, { durationMs: "5" }]) {
      expect((await call("POST", "/api/metrics/scan", { guest: GUEST }, timing(bad))).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await call("GET", "/api/metrics/scan", { guest: GUEST })).status).toBe(405);
    expect(store.scanDays.size).toBe(0);
  });
});

async function saveGuide(who: Who, level = 2) {
  const payload = {
    report: { kind: "quick", media: { title: "Hatchet", creator: "Gary Paulsen", mediaType: "book", year: "1987" } },
    model: "gemini-3-flash-preview",
    generatedAt: NOW.toISOString(),
    level,
  };
  const res = await call("POST", "/api/guides", who, { payload });
  return res.body.id as string;
}

describe("feedback", () => {
  it("keeps one anonymous rating per person per guide, with the guide's details from the server", async () => {
    const id = await saveGuide({ token: ALICE });
    const res = await call("PUT", `/api/guides/${id}/feedback`, { token: ALICE }, { rating: "down", reasons: ["missed", "missed", "slow"], comment: " Missed the swearing. " });
    expect(res).toEqual({ status: 200, body: { rating: "down", reasons: ["missed", "slow"], comment: "Missed the swearing." } });
    // Changing it replaces it; someone else's is separate.
    await call("PUT", `/api/guides/${id}/feedback`, { token: ALICE }, { rating: "up", reasons: ["slow"] });
    await call("PUT", `/api/guides/${id}/feedback`, { guest: GUEST }, { rating: "down", reasons: ["inaccurate"] });
    const list = await store.listFeedback("2026-01-01", 10);
    expect(list).toHaveLength(2);
    const mine = list.find((f) => f.own)!;
    expect(mine).toMatchObject({ rating: "up", reasons: [], title: "Hatchet", mediaType: "book", kind: "quick", level: 2, model: "gemini-3-flash-preview", signedIn: true });
    expect(list.find((f) => !f.own)).toMatchObject({ rating: "down", reasons: ["inaccurate"], signedIn: false });
    expect(JSON.stringify(list)).not.toMatch(/alice|guest:/);
  });

  it("refuses bad feedback, unknown guides and too much in a day", async () => {
    const id = await saveGuide({ guest: GUEST });
    expect((await call("PUT", `/api/guides/${id}/feedback`, {}, { rating: "up" })).status).toBe(401);
    expect((await call("PUT", `/api/guides/${id}/feedback`, { guest: GUEST }, { rating: "meh" })).status).toBe(400);
    expect((await call("PUT", `/api/guides/${id}/feedback`, { guest: GUEST }, { rating: "down", reasons: ["bogus"] })).status).toBe(400);
    expect((await call("PUT", `/api/guides/${id}/feedback`, { guest: GUEST }, { rating: "up", comment: "x".repeat(1001) })).status).toBe(400);
    expect((await call("PUT", `/api/guides/AAAAAAAAAAAAAAAA/feedback`, { guest: GUEST }, { rating: "up" })).status).toBe(404);
    expect((await call("POST", `/api/guides/${id}/feedback`, { guest: GUEST }, { rating: "up" })).status).toBe(405);
    for (let i = 0; i < OWNER_DAILY_FEEDBACK; i++) await call("PUT", `/api/guides/${id}/feedback`, { guest: GUEST }, { rating: "up" });
    expect((await call("PUT", `/api/guides/${id}/feedback`, { guest: GUEST }, { rating: "up" })).status).toBe(429);
  });
});

describe("admin metrics", () => {
  it("is for admins only", async () => {
    expect((await call("GET", "/api/admin/metrics", { token: ALICE })).status).toBe(403);
    expect((await call("GET", "/api/admin/metrics")).status).toBe(401);
  });

  it("adds up scan times, the included AI's response times and feedback", async () => {
    for (const ms of [20_000, 25_000, 40_000]) await call("POST", "/api/metrics/scan", { guest: GUEST }, timing({ durationMs: ms }));
    await call("POST", "/api/metrics/scan", { guest: GUEST }, timing({ outcome: "cancelled", durationMs: 3000 }));
    await call("POST", "/api/metrics/scan", { guest: GUEST }, timing({ phase: "quick", level: 1, durationMs: 6000 }));
    await store.recordUsage({ at: NOW.toISOString(), email: "a@x.com", provider: "gemini", model: "gemini-3.8-flash", status: 200, inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, searches: 0, costUsd: 0, durationMs: 12_000, task: "full4.review" });
    // Failures and untagged requests don't count toward response times.
    await store.recordUsage({ at: NOW.toISOString(), email: "a@x.com", provider: "gemini", model: "gemini-3.8-flash", status: 500, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, searches: 0, costUsd: 0, durationMs: 90_000, task: "full4.review" });
    await store.recordUsage({ at: NOW.toISOString(), email: "a@x.com", provider: "gemini", model: "gemini-old", status: 200, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, searches: 0, costUsd: 0, durationMs: 1000 });
    const id = await saveGuide({ guest: GUEST }, 4);
    await call("PUT", `/api/guides/${id}/feedback`, { guest: GUEST }, { rating: "down", reasons: ["slow"], comment: "Took ages" });
    await call("PUT", `/api/guides/${id}/feedback`, { token: ALICE }, { rating: "up" });

    const res = await call("GET", "/api/admin/metrics", { token: ADMIN }, undefined, "days=7");
    expect(res.status).toBe(200);
    const m = res.body;
    expect(m.projectId).toBe("demo-project");
    expect(m.scans).toEqual([
      expect.objectContaining({ phase: "quick", level: 1, via: "own", ok: 1, error: 0, cancelled: 0 }),
      expect.objectContaining({ phase: "guide", level: 4, via: "own", provider: "gemini", ok: 3, cancelled: 1 }),
    ]);
    expect(m.scans[1].time).toMatchObject({ count: 3, meanMs: 28_333 });
    expect(m.byStop).toEqual([
      expect.objectContaining({ phase: "quick", level: 1, ok: 1 }),
      expect.objectContaining({ phase: "guide", level: 4, ok: 3, cancelled: 1, time: expect.objectContaining({ count: 3 }) }),
    ]);
    expect(m.overall).toMatchObject({ quick: { ok: 1 }, identify: { ok: 0, time: null }, guide: { ok: 3, cancelled: 1, time: { count: 3 } } });
    expect(m.days).toHaveLength(7);
    expect(m.days.at(-1)).toMatchObject({ day: "2026-12-12", quick: { count: 1 }, guide: { count: 3 } });
    expect(m.days[0]).toEqual({ day: "2026-12-06", quick: null, guide: null });
    expect(m.requests).toEqual([{ task: "full4.review", model: "gemini-3.8-flash", time: expect.objectContaining({ count: 1, meanMs: 12_000 }) }]);
    expect(m.feedback).toMatchObject({ up: 1, down: 1, byLevel: [{ level: 4, up: 1, down: 1 }], reasons: [{ reason: "slow", count: 1 }], truncated: false });
    expect(m.feedback.recent.map((f: { comment: string }) => f.comment).sort()).toEqual(["", "Took ages"]);
  });
});
