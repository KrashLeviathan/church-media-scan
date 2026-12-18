import { beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error -- a plain-JavaScript test helper shared with the emulator suite
import { kindOf, respond } from "../../scripts/mock-ai.mjs";
import { defaultSettings } from "./aiProxy.js";
import { handleApi, type ApiDeps } from "./api.js";
import { loadConfig } from "./config.js";
import type { DecodedToken, HttpRequest } from "./http.js";
import { runScan, type WorkerDeps } from "./scanWorker.js";
import { STALE_AFTER_MS, STALE_MESSAGE } from "./scans.js";
import { MemoryStore, type FeatureScope, type ScanJob } from "./store.js";

const START = new Date("2026-12-12T15:00:00Z");
const ALICE = "token-alice-xxxxxxxxxxxxxxxx";
const BOB = "token-bob-xxxxxxxxxxxxxxxxxx";
const ADMIN = "token-admin-xxxxxxxxxxxxxxxx";
const TOKENS: Record<string, DecodedToken> = {
  [ALICE]: { uid: "u1", email: "alice@example.com", email_verified: true, firebase: { sign_in_provider: "google.com" } },
  [BOB]: { uid: "u2", email: "bob@example.com", email_verified: true, firebase: { sign_in_provider: "google.com" } },
  [ADMIN]: { uid: "u0", email: "admin@example.com", email_verified: true, firebase: { sign_in_provider: "google.com" } },
};

const identification = {
  found: true,
  title: "The Hobbit",
  creator: "J. R. R. Tolkien",
  mediaType: "book",
  year: "1937",
  isbn: "",
  confidence: "high",
  notes: "Read from the cover.",
};

let store: MemoryStore;
let now: Date;
let deps: ApiDeps;
let upstream: ReturnType<typeof vi.fn>;

async function call(method: string, path: string, token: string | null, body?: unknown) {
  const headers: HttpRequest["headers"] = token ? { authorization: `Bearer ${token}` } : {};
  const req: HttpRequest = { method, path, query: "", headers, rawBody: body === undefined ? undefined : Buffer.from(JSON.stringify(body)) };
  const r = await handleApi(req, deps);
  return { status: r.status, body: JSON.parse(r.body), headers: r.headers };
}

async function flag(scope: FeatureScope) {
  const s = await store.getSettings(defaultSettings(deps.config));
  await store.saveSettings({ ...s, features: { ...s.features, backgroundScans: scope } });
}

const startGuide = (token = ALICE, level = 4) => call("POST", "/api/scans", token, { level, identification });

function workerDeps(): WorkerDeps {
  return { config: deps.config, store, apiKey: "test-included-key", fetch: upstream as unknown as typeof fetch, now: () => now };
}

beforeEach(async () => {
  store = new MemoryStore();
  now = START;
  await store.setAllowed("alice@example.com", true, "admin@example.com", START);
  await store.setAllowed("bob@example.com", true, "admin@example.com", START);
  deps = {
    config: loadConfig({ ADMIN_EMAILS: "admin@example.com", MANAGED_AI_PROVIDER: "gemini", MANAGED_AI_ENABLED: "true" }),
    store,
    verify: async (t) => {
      if (!TOKENS[t]) throw new Error("bad token");
      return TOKENS[t]!;
    },
    now: () => now,
  };
  // Answers like the mock providers of the emulator suite, by which step a request is for.
  upstream = vi.fn(async (url: string, init: RequestInit) => {
    const provider = new URL(url).hostname.includes("googleapis") ? "gemini" : new URL(url).hostname.includes("anthropic") ? "anthropic" : "openai";
    return new Response(JSON.stringify(respond(provider, kindOf(String(init.body)))), { status: 200, headers: { "content-type": "application/json" } });
  });
  await flag("all");
});

describe("starting a background scan", () => {
  it("needs a sign-in, the flag, and access to the included AI", async () => {
    expect((await call("POST", "/api/scans", null, { level: 4, identification })).status).toBe(401);
    await flag("admins");
    const off = await startGuide();
    expect(off.status).toBe(403);
    expect(off.body.error.code).toBe("feature_off");
    expect((await startGuide(ADMIN)).status).toBe(201);
    await flag("all");
    await store.setAllowed("bob@example.com", false, "admin@example.com", START);
    expect((await startGuide(BOB)).body.error.code).toBe("not_allowed");
  });

  it("refuses at once when the daily limit or the included AI's switch would refuse its requests", async () => {
    const s = await store.getSettings(defaultSettings(deps.config));
    await store.saveSettings({ ...s, dailyRequestLimit: 1 });
    await store.reserveRequest("alice@example.com", { isAdmin: false, limit: 1, dailySpendUsd: 0, monthlySpendUsd: 0, now });
    expect((await startGuide()).body.error.code).toBe("daily_limit");
    await store.saveSettings({ ...s, includedAiEnabled: false });
    expect((await startGuide()).body.error.code).toBe("switched_off");
  });

  it("takes a confirmed work for a full guide, and a work or a typed title for a quick check", async () => {
    expect((await call("POST", "/api/scans", ALICE, { level: 3 })).status).toBe(400);
    expect((await call("POST", "/api/scans", ALICE, { level: 3, typedQuery: "hobbit" })).status).toBe(400);
    expect((await call("POST", "/api/scans", ALICE, { level: 2, identification, typedQuery: "hobbit" })).status).toBe(400);
    expect((await call("POST", "/api/scans", ALICE, { level: 2 })).status).toBe(400);
    expect((await call("POST", "/api/scans", ALICE, { level: 4, identification: { ...identification, title: "x".repeat(301) } })).status).toBe(400);

    const typed = await call("POST", "/api/scans", ALICE, { level: 2, typedQuery: "the hobbit" });
    expect(typed.status).toBe(201);
    expect(typed.body.scan).toMatchObject({ level: 2, status: "queued", title: "the hobbit", canCancel: true });
    const guide = await startGuide();
    expect(guide.body.scan).toMatchObject({ level: 4, status: "queued", title: "The Hobbit", creator: "J. R. R. Tolkien", mediaType: "book" });
    // The browser never sees the owner or what the scan works from.
    expect(guide.body.scan.owner).toBeUndefined();
    expect(guide.body.scan.input).toBeUndefined();
  });

  it("allows a few scans at once per person", async () => {
    for (let i = 0; i < 3; i++) expect((await startGuide()).status).toBe(201);
    const fourth = await startGuide();
    expect(fourth.status).toBe(429);
    expect((await startGuide(BOB)).status).toBe(201);
  });
});

describe("a person's scans", () => {
  it("are listed and opened only by their owner", async () => {
    const { scan } = (await startGuide()).body;
    expect((await call("GET", "/api/scans", ALICE)).body.scans.map((s: { id: string }) => s.id)).toEqual([scan.id]);
    expect((await call("GET", "/api/scans", BOB)).body.scans).toEqual([]);
    expect((await call("GET", `/api/scans/${scan.id}`, ALICE)).body.scan.id).toBe(scan.id);
    expect((await call("GET", `/api/scans/${scan.id}`, BOB)).status).toBe(404);
    expect((await call("POST", `/api/scans/${scan.id}/cancel`, BOB)).status).toBe(404);
  });

  it("can be cancelled while queued or researching, not once a guide is being written", async () => {
    const a = (await startGuide()).body.scan;
    const cancelled = await call("POST", `/api/scans/${a.id}/cancel`, ALICE);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.scan.status).toBe("cancelled");
    expect((await store.getScan(a.id))!.input).toBeNull();
    // Cancelled scans leave the list, and count as cancelled in the timings.
    expect((await call("GET", "/api/scans", ALICE)).body.scans).toEqual([]);
    expect(Object.values((await store.scanReport("2026-12-12"))[0]!.phases)[0]).toMatchObject({ cancelled: 1 });

    const b = (await startGuide()).body.scan;
    await store.updateScan(b.id, () => ({ status: "researching", startedAt: now.toISOString() }));
    expect((await call("GET", `/api/scans/${b.id}`, ALICE)).body.scan.canCancel).toBe(true);
    await store.updateScan(b.id, () => ({ status: "writing" }));
    const late = await call("POST", `/api/scans/${b.id}/cancel`, ALICE);
    expect(late.status).toBe(409);
    expect(late.body.scan).toMatchObject({ status: "writing", canCancel: false });

    const quick = (await call("POST", "/api/scans", ALICE, { level: 2, typedQuery: "hobbit" })).body.scan;
    await store.updateScan(quick.id, () => ({ status: "checking", startedAt: now.toISOString() }));
    expect((await call("POST", `/api/scans/${quick.id}/cancel`, ALICE)).status).toBe(409);
  });

  it("count as failed once lost, and a failed one can be tried again or dismissed", async () => {
    const a = (await startGuide()).body.scan;
    await store.updateScan(a.id, () => ({ status: "researching", startedAt: now.toISOString() }));
    expect((await call("DELETE", `/api/scans/${a.id}`, ALICE)).status).toBe(409);
    now = new Date(START.getTime() + STALE_AFTER_MS + 1000);
    const lost = (await call("GET", `/api/scans/${a.id}`, ALICE)).body.scan;
    expect(lost).toMatchObject({ status: "failed", error: STALE_MESSAGE, canRetry: true, canCancel: false });

    const retried = await call("POST", `/api/scans/${a.id}/retry`, ALICE, { reviewPrompt: "Be brief." });
    expect(retried.status).toBe(201);
    expect(retried.body.scan).toMatchObject({ status: "queued", level: 4, title: "The Hobbit" });
    expect(await store.getScan(a.id)).toBeNull();
    expect((await store.getScan(retried.body.scan.id))!.input).toMatchObject({ identification, reviewPrompt: "Be brief." });

    await store.updateScan(retried.body.scan.id, () => ({ status: "failed", error: "Nope." }));
    expect((await call("DELETE", `/api/scans/${retried.body.scan.id}`, ALICE)).status).toBe(200);
    expect((await call("GET", "/api/scans", ALICE)).body.scans).toEqual([]);
  });
});

describe("the scan worker", () => {
  async function runOne(body: unknown): Promise<ScanJob> {
    const res = await call("POST", "/api/scans", ALICE, body);
    expect(res.status).toBe(201);
    await runScan(res.body.scan.id, workerDeps());
    return (await store.getScan(res.body.scan.id))!;
  }

  it("writes a full guide with the included AI, saves it to the owner's history and records it", async () => {
    const job = await runOne({ level: 4, identification, reviewPrompt: "Custom instructions here." });
    expect(job).toMatchObject({ status: "done", input: null, error: null, title: expect.any(String) });
    const guide = (await store.getGuide(job.guideId!))!;
    expect(guide.owner).toBe("user:alice@example.com");
    expect(JSON.parse(guide.payload)).toMatchObject({ level: 4, model: "gemini-3.8-flash", report: { media: expect.any(Object) } });
    // Research, then writing, both through the proxy's checks: tagged, counted and priced.
    const tasks = store.events.map((e) => [e.task, e.email]);
    expect(tasks).toEqual([
      ["full4.review", "alice@example.com"],
      ["full4.review", "alice@example.com"],
    ]);
    expect(String(upstream.mock.calls[1]![1].body)).toContain("Custom instructions here.");
    expect((await store.getMember("alice@example.com"))!.usageDayRequests).toBe(2);
    expect(Object.entries((await store.scanReport("2026-12-12"))[0]!.phases)).toEqual([["guide|4|included|gemini", expect.objectContaining({ ok: 1 })]]);
    // Done but not yet opened: listed as a new result until the owner opens the guide.
    expect((await call("GET", "/api/scans", ALICE)).body.scans[0]).toMatchObject({ status: "done", guideId: job.guideId });
    await call("POST", `/api/guides/${job.guideId}/keep`, ALICE);
    expect((await call("GET", "/api/scans", ALICE)).body.scans).toEqual([]);
  });

  it("checks a typed title, or a work the page read from a photo, without ever getting a photo", async () => {
    const typed = await runOne({ level: 2, typedQuery: "the hobbit" });
    expect(typed.status).toBe("done");
    expect(String(upstream.mock.calls[0]![1].body)).toContain("the hobbit");
    upstream.mockClear();
    const read = await runOne({ level: 1, identification });
    expect(read.status).toBe("done");
    // Stop 1 with Gemini: the page identified it, so only the Decisions API is asked.
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(String(upstream.mock.calls[0]![0])).toContain("/v1beta/decisions");
    for (const [, init] of upstream.mock.calls) expect(String(init.body)).not.toContain("inlineData");
  });

  it("fails with the included AI's own explanation, keeping what Try again needs", async () => {
    const s = await store.getSettings(defaultSettings(deps.config));
    await store.saveSettings({ ...s, dailyRequestLimit: 1 });
    const job = await runOne({ level: 3, identification });
    expect(job.status).toBe("failed");
    expect(job.error).toMatch(/today's limit/);
    expect(job.input).toEqual({ identification });
    expect(Object.values((await store.scanReport("2026-12-12"))[0]!.phases)[0]).toMatchObject({ error: 1 });
  });

  it("does nothing for a scan that isn't queued, so a repeated trigger can't run it twice", async () => {
    const res = await startGuide();
    await call("POST", `/api/scans/${res.body.scan.id}/cancel`, ALICE);
    await runScan(res.body.scan.id, workerDeps());
    expect(upstream).not.toHaveBeenCalled();
    expect((await store.getScan(res.body.scan.id))!.status).toBe("cancelled");
  });

  it("stops the request in flight when the scan is cancelled while it researches", async () => {
    const res = await startGuide();
    const id = res.body.scan.id;
    upstream.mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
          void call("POST", `/api/scans/${id}/cancel`, ALICE);
        }),
    );
    await runScan(id, workerDeps());
    expect(upstream).toHaveBeenCalledTimes(1);
    const job = (await store.getScan(id))!;
    expect(job.status).toBe("cancelled");
    expect(job.guideId).toBeNull();
    expect(store.guides.size).toBe(0);
    expect(store.events.at(-1)).toMatchObject({ status: 499 });
  });
});
