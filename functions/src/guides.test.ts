import { beforeEach, describe, expect, it } from "vitest";
import { handleApi, type ApiDeps } from "./api.js";
import { loadConfig } from "./config.js";
import { OWNER_DAILY_GUIDES, OWNER_DAILY_KEEPS } from "./guides.js";
import type { DecodedToken, HttpRequest } from "./http.js";
import { MemoryStore } from "./store.js";

const START = new Date("2026-12-12T15:00:00Z");
const DAY = 86_400_000;
const ALICE = "token-alice-xxxxxxxxxxxxxxxx";
const BOB = "token-bob-xxxxxxxxxxxxxxxxxx";
const TOKENS: Record<string, DecodedToken> = {
  [ALICE]: { uid: "u1", email: "Alice@Example.com", email_verified: true, firebase: { sign_in_provider: "google.com" } },
  [BOB]: { uid: "u2", email: "bob@example.com", email_verified: true, firebase: { sign_in_provider: "google.com" } },
};
const GUEST = "g".repeat(43);
const OTHER_GUEST = "h".repeat(43);

let store: MemoryStore;
let now: Date;
let deps: ApiDeps;

type Who = { token?: string; guest?: string };

function call(method: string, path: string, who: Who = {}, body?: unknown): Promise<{ status: number; body: any; headers: Record<string, string> }> {
  const headers: HttpRequest["headers"] = {};
  if (who.token) headers.authorization = `Bearer ${who.token}`;
  if (who.guest) headers["x-guest-key"] = who.guest;
  const req: HttpRequest = { method, path, query: "", headers, rawBody: body === undefined ? undefined : Buffer.from(JSON.stringify(body)) };
  return handleApi(req, deps).then((r) => ({ status: r.status, body: JSON.parse(r.body), headers: r.headers }));
}

const payload = (title = "The Lion, the Witch and the Wardrobe") => ({
  report: { media: { title, creator: "C. S. Lewis", mediaType: "book", year: "1950", summary: "Four children..." }, bottomLine: "Great." },
  model: "gemini-3.8-flash",
  generatedAt: "2026-12-12T14:59:00Z",
});

const save = (who: Who, title?: string) => call("POST", "/api/guides", who, { payload: payload(title) });

beforeEach(() => {
  store = new MemoryStore();
  now = START;
  deps = {
    config: loadConfig({ ADMIN_EMAILS: "admin@example.com", GUEST_GUIDES_PER_DAY: "5" }),
    store,
    verify: async (t) => {
      if (!TOKENS[t]) throw new Error("bad token");
      return TOKENS[t]!;
    },
    now: () => now,
  };
});

describe("saved guides", () => {
  it("saves a guide under a short random key that anyone with the key can open, for 30 days", async () => {
    const saved = await save({ guest: GUEST });
    expect(saved.status).toBe(201);
    expect(saved.body.id).toMatch(/^[\w-]{16}$/);
    expect(saved.body.expiresAt).toBe(new Date(START.getTime() + 30 * DAY).toISOString());

    // No credentials needed to open it: the key is the capability.
    const opened = await call("GET", `/api/guides/${saved.body.id}`);
    expect(opened.status).toBe(200);
    expect(opened.body.payload).toEqual(payload());
    expect(opened.headers["Cache-Control"]).toBe("no-store");

    // Guest keys are stored hashed, never as sent.
    expect(JSON.stringify([...store.guides.values()])).not.toContain(GUEST);

    now = new Date(START.getTime() + 30 * DAY - 1);
    expect((await call("GET", `/api/guides/${saved.body.id}`)).status).toBe(200);
    now = new Date(START.getTime() + 30 * DAY);
    const expired = await call("GET", `/api/guides/${saved.body.id}`);
    expect(expired.status).toBe(404);
    expect(expired.body.error.message).toContain("30 days");
    expect((await call("GET", "/api/guides", { guest: GUEST })).body.guides).toEqual([]);
  });

  it("lists only the caller's own guides, newest first, without their contents", async () => {
    await save({ guest: GUEST }, "First");
    now = new Date(START.getTime() + 1000);
    await save({ guest: GUEST }, "Second");
    await save({ guest: OTHER_GUEST }, "Someone else's");
    await save({ token: ALICE }, "Alice's");

    const mine = await call("GET", "/api/guides", { guest: GUEST });
    expect(mine.body.guides.map((g: { title: string }) => g.title)).toEqual(["Second", "First"]);
    expect(mine.body.guides[0]).toEqual({
      id: expect.any(String),
      title: "Second",
      creator: "C. S. Lewis",
      mediaType: "book",
      year: "1950",
      createdAt: now.toISOString(),
      expiresAt: expect.any(String),
      addedAt: now.toISOString(),
      shared: false,
    });
    expect((await call("GET", "/api/guides", { token: ALICE })).body.guides.map((g: { title: string }) => g.title)).toEqual(["Alice's"]);
    expect((await call("GET", "/api/guides", { token: BOB })).body.guides).toEqual([]);
  });

  it("needs a sign-in or a well-formed guest key to save, list or delete", async () => {
    expect((await call("GET", "/api/guides")).status).toBe(401);
    expect((await save({})).status).toBe(401);
    expect((await save({ guest: "short" })).status).toBe(401);
    expect((await call("GET", "/api/guides", { token: "token-nobody-xxxxxxxxxxxxxx" })).status).toBe(401);
    expect((await call("DELETE", "/api/guides/aaaaaaaaaaaaaaaa")).status).toBe(401);
  });

  it("lets only the owner delete a guide", async () => {
    const { body } = await save({ token: ALICE });
    expect((await call("DELETE", `/api/guides/${body.id}`, { token: BOB })).status).toBe(404);
    expect((await call("DELETE", `/api/guides/${body.id}`, { guest: GUEST })).status).toBe(404);
    expect((await call("GET", `/api/guides/${body.id}`)).status).toBe(200);
    expect((await call("DELETE", `/api/guides/${body.id}`, { token: ALICE })).body).toEqual({ deleted: true });
    expect((await call("GET", `/api/guides/${body.id}`)).status).toBe(404);
  });

  it("moves a device's guest guides into the account that signs in there", async () => {
    await save({ guest: GUEST }, "Before sign-in");
    await save({ guest: OTHER_GUEST }, "Another device");
    expect((await call("POST", "/api/guides/claim", { guest: GUEST })).status).toBe(401);
    expect((await call("POST", "/api/guides/claim", { token: ALICE })).status).toBe(400);

    expect((await call("POST", "/api/guides/claim", { token: ALICE, guest: GUEST })).body).toEqual({ moved: 1 });
    expect((await call("GET", "/api/guides", { token: ALICE })).body.guides.map((g: { title: string }) => g.title)).toEqual(["Before sign-in"]);
    expect((await call("GET", "/api/guides", { guest: GUEST })).body.guides).toEqual([]);
    expect((await call("GET", "/api/guides", { guest: OTHER_GUEST })).body.guides).toHaveLength(1);
  });

  it("rejects malformed and oversized guides", async () => {
    expect((await call("POST", "/api/guides", { guest: GUEST }, { payload: { report: {} } })).status).toBe(400);
    expect((await call("POST", "/api/guides", { guest: GUEST }, { nope: true })).status).toBe(400);
    const big = payload();
    (big.report as Record<string, unknown>).filler = "x".repeat(120_000);
    expect((await call("POST", "/api/guides", { guest: GUEST }, { payload: big })).status).toBe(400);
    expect(store.guides.size).toBe(0);
  });

  it("limits how many guides one person, one device and all guests together can save per day", async () => {
    // All guests share GUEST_GUIDES_PER_DAY (5 here).
    for (let i = 0; i < 5; i++) expect((await save({ guest: `${i}`.repeat(40) })).status).toBe(201);
    const capped = await save({ guest: GUEST });
    expect(capped.status).toBe(429);
    expect(capped.body.error.code).toBe("rate_limited");
    // Signed-in people have their own limit.
    for (let i = 0; i < OWNER_DAILY_GUIDES; i++) expect((await save({ token: ALICE })).status).toBe(201);
    expect((await save({ token: ALICE })).status).toBe(429);
    expect((await save({ token: BOB })).status).toBe(201);
    // Counters start again the next UTC day.
    now = new Date(START.getTime() + DAY);
    expect((await save({ guest: GUEST })).status).toBe(201);
    expect((await save({ token: ALICE })).status).toBe(201);
  });

  it("adds a guide someone opens from a link to their own history, once", async () => {
    const { body } = await save({ token: ALICE }, "Alice's guide");
    const keep = (who: Who) => call("POST", `/api/guides/${body.id}/keep`, who);

    // Opening your own guide adds nothing.
    expect((await keep({ token: ALICE })).body).toEqual({ added: false, mine: true });

    now = new Date(START.getTime() + 60_000);
    expect((await keep({ token: BOB })).body).toEqual({ added: true, mine: false });
    expect((await keep({ token: BOB })).body).toEqual({ added: false, mine: false });
    expect((await keep({ guest: GUEST })).body).toEqual({ added: true, mine: false });

    const bobs = (await call("GET", "/api/guides", { token: BOB })).body.guides;
    expect(bobs).toEqual([
      expect.objectContaining({ id: body.id, title: "Alice's guide", shared: true, createdAt: START.toISOString(), addedAt: now.toISOString(), expiresAt: body.expiresAt }),
    ]);
    // Alice's own list shows it once, as hers.
    expect((await call("GET", "/api/guides", { token: ALICE })).body.guides).toEqual([expect.objectContaining({ id: body.id, shared: false })]);
    expect((await keep({})).status).toBe(401);
    expect((await call("POST", "/api/guides/aaaaaaaaaaaaaaaa/keep", { token: BOB })).status).toBe(404);
    expect((await call("GET", `/api/guides/${body.id}/keep`, { token: BOB })).status).toBe(405);
  });

  it("lets someone remove a shared guide from their list without deleting it", async () => {
    const { body } = await save({ token: ALICE });
    await call("POST", `/api/guides/${body.id}/keep`, { token: BOB });
    expect((await call("DELETE", `/api/guides/${body.id}`, { token: BOB })).body).toEqual({ deleted: true });
    expect((await call("GET", "/api/guides", { token: BOB })).body.guides).toEqual([]);
    expect((await call("GET", `/api/guides/${body.id}`)).status).toBe(200);
    expect((await call("GET", "/api/guides", { token: ALICE })).body.guides).toHaveLength(1);
    expect((await call("DELETE", `/api/guides/${body.id}`, { token: BOB })).status).toBe(404);
  });

  it("takes a guide out of everyone's history when its owner deletes it, or when it expires", async () => {
    const a = await save({ token: ALICE }, "Deleted");
    const b = await save({ token: ALICE }, "Expires");
    for (const g of [a, b]) {
      await call("POST", `/api/guides/${g.body.id}/keep`, { token: BOB });
      await call("POST", `/api/guides/${g.body.id}/keep`, { guest: GUEST });
    }
    await call("DELETE", `/api/guides/${a.body.id}`, { token: ALICE });
    expect((await call("GET", "/api/guides", { token: BOB })).body.guides.map((g: { title: string }) => g.title)).toEqual(["Expires"]);
    expect([...store.refs.values()].some((r) => r.guideId === a.body.id)).toBe(false);
    now = new Date(START.getTime() + 30 * DAY);
    expect((await call("GET", "/api/guides", { token: BOB })).body.guides).toEqual([]);
    expect((await call("GET", "/api/guides", { guest: GUEST })).body.guides).toEqual([]);
    expect((await call("POST", `/api/guides/${b.body.id}/keep`, { token: BOB })).status).toBe(404);
  });

  it("moves shared guides into the account too, without doubling up", async () => {
    const alices = await save({ token: ALICE }, "Alice's");
    const bobs = await save({ token: BOB }, "Bob's");
    const charlies = await save({ guest: OTHER_GUEST }, "A friend's");
    for (const g of [alices, bobs, charlies]) await call("POST", `/api/guides/${g.body.id}/keep`, { guest: GUEST });
    await call("POST", `/api/guides/${bobs.body.id}/keep`, { token: ALICE });

    await call("POST", "/api/guides/claim", { token: ALICE, guest: GUEST });
    const list = (await call("GET", "/api/guides", { token: ALICE })).body.guides;
    expect(list.map((g: { title: string; shared: boolean }) => [g.title, g.shared]).sort()).toEqual([
      ["A friend's", true],
      ["Alice's", false],
      ["Bob's", true],
    ]);
    expect((await call("GET", "/api/guides", { guest: GUEST })).body.guides).toEqual([]);
  });

  it("limits how many shared guides can be added per day", async () => {
    const { body } = await save({ token: ALICE });
    for (let i = 0; i < 25; i++) expect((await call("POST", `/api/guides/${body.id}/keep`, { guest: `${i}`.padStart(40, "x") })).status).toBe(200);
    // All guests together: 5 × GUEST_GUIDES_PER_DAY (5 here).
    expect((await call("POST", `/api/guides/${body.id}/keep`, { guest: GUEST })).status).toBe(429);
    expect(OWNER_DAILY_KEEPS).toBeGreaterThan(OWNER_DAILY_GUIDES);
  });

  it("marks quick checks from fast mode in the owner's history and in histories they're shared into", async () => {
    const quick = { ...payload("Quick one"), report: { ...payload("Quick one").report, kind: "quick" } };
    const saved = await call("POST", "/api/guides", { token: ALICE }, { payload: quick });
    now = new Date(START.getTime() + 1000);
    await save({ token: ALICE }, "Full one");
    expect(saved.status).toBe(201);
    const mine = (await call("GET", "/api/guides", { token: ALICE })).body.guides;
    expect(mine.map((g: { title: string; kind?: string }) => [g.title, g.kind])).toEqual([
      ["Full one", undefined],
      ["Quick one", "quick"],
    ]);
    // Other values are ignored rather than stored.
    now = new Date(START.getTime() + 2000);
    await call("POST", "/api/guides", { token: BOB }, { payload: { ...payload("Odd"), report: { ...payload("Odd").report, kind: "<b>x</b>" } } });
    now = new Date(START.getTime() + 3000);
    await call("POST", `/api/guides/${saved.body.id}/keep`, { token: BOB });
    const bobs = (await call("GET", "/api/guides", { token: BOB })).body.guides;
    expect(bobs.map((g: { title: string; kind?: string; shared: boolean }) => [g.title, g.kind, g.shared])).toEqual([
      ["Quick one", "quick", true],
      ["Odd", undefined, false],
    ]);
  });

  it("records how thorough each guide was (its slider stop) in the owner's history and in histories it's shared into", async () => {
    const quick = { ...payload("Quick one"), report: { ...payload("Quick one").report, kind: "quick" }, level: 2 };
    const saved = await call("POST", "/api/guides", { token: ALICE }, { payload: quick });
    expect(saved.status).toBe(201);
    now = new Date(START.getTime() + 1000);
    await call("POST", "/api/guides", { token: ALICE }, { payload: { ...payload("Thorough one"), level: 3 } });
    now = new Date(START.getTime() + 2000);
    await save({ token: ALICE }, "Older one"); // saved before levels were recorded
    const mine = (await call("GET", "/api/guides", { token: ALICE })).body.guides;
    expect(mine.map((g: { title: string; level?: number }) => [g.title, g.level])).toEqual([
      ["Older one", undefined],
      ["Thorough one", 3],
      ["Quick one", 2],
    ]);
    // The whole payload keeps it too, for the guide page.
    expect((await call("GET", `/api/guides/${saved.body.id}`)).body.payload.level).toBe(2);
    now = new Date(START.getTime() + 3000);
    await call("POST", `/api/guides/${saved.body.id}/keep`, { token: BOB });
    const bobs = (await call("GET", "/api/guides", { token: BOB })).body.guides;
    expect(bobs.map((g: { title: string; level?: number; shared: boolean }) => [g.title, g.level, g.shared])).toEqual([["Quick one", 2, true]]);
    // Anything but a stop from 1 to 4 is refused.
    for (const level of [0, 5, "4", 2.5]) {
      expect((await call("POST", "/api/guides", { token: BOB }, { payload: { ...payload("Bad"), level } })).status).toBe(400);
    }
  });

  it("refuses unknown paths and methods", async () => {
    expect((await call("GET", "/api/guides/not-a-key")).status).toBe(404);
    expect((await call("PUT", "/api/guides", { guest: GUEST })).status).toBe(405);
    expect((await call("GET", "/api/guides/claim", { token: ALICE })).status).toBe(405);
  });
});
