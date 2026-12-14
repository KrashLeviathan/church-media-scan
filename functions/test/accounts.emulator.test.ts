import { describe, expect, it } from "vitest";

// These run inside `firebase emulators:exec` (see scripts/test-with-emulators.mjs), with the Auth and
// Firestore emulators, and the AI proxy pointed at scripts/mock-ai.mjs.
const HOSTING = "http://127.0.0.1:5002";
const AI_FUNCTION = "http://127.0.0.1:5001/demo-church-media-scan/us-central1/ai";
const AUTH = "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1";
// ADMIN_EMAILS in functions/.env.demo-church-media-scan
const ADMIN = "admin@example.com";

/** Signs in to the Auth emulator as a Google user and returns an ID token. */
async function googleToken(email: string): Promise<string> {
  const idToken = JSON.stringify({ sub: `sub-${email}`, email, email_verified: true, name: email.split("@")[0] });
  const res = await fetch(`${AUTH}/accounts:signInWithIdp?key=demo-api-key`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ postBody: `id_token=${encodeURIComponent(idToken)}&providerId=google.com`, requestUri: "http://localhost", returnSecureToken: true }),
  });
  const body = (await res.json()) as { idToken?: string };
  if (!body.idToken) throw new Error(`Auth emulator sign-in failed: ${JSON.stringify(body)}`);
  return body.idToken;
}

async function api(path: string, token: string, init: { method?: string; body?: unknown } = {}) {
  const res = await fetch(`${HOSTING}${path}`, {
    method: init.method ?? "GET",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

const geminiRequest = (prompt: string) => ({
  systemInstruction: { parts: [{ text: prompt }] },
  contents: [{ role: "user", parts: [{ text: "lion witch wardrobe" }] }],
});

describe("accounts and the included AI (emulated)", () => {
  it("records sign-ins, lets an admin grant access, and proxies AI calls for allowed people only", async () => {
    const userEmail = `person-${Date.now()}@example.com`;
    const [admin, user] = await Promise.all([googleToken(ADMIN), googleToken(userEmail)]);

    // A new person starts without access.
    const first = await api("/api/session", user, { method: "POST" });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ email: userEmail, isAdmin: false, allowed: false, managed: null });

    const aiCall = (token: string) =>
      fetch(`${HOSTING}/api/ai/gemini/v1beta/models/gemini-3.5-flash-lite:generateContent`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(geminiRequest("You identify media")),
      });
    const refused = await aiCall(user);
    expect(refused.status).toBe(403);
    expect(refused.headers.get("x-cms-error")).toBe("not_allowed");

    // Only admins can use the admin API.
    expect((await api("/api/admin/members", user)).status).toBe(403);

    const adminSession = await api("/api/session", admin, { method: "POST" });
    expect(adminSession.body).toMatchObject({ isAdmin: true, allowed: true, managed: { provider: "gemini", configured: true } });

    const members = await api("/api/admin/members", admin);
    expect(members.body.members.map((m: { email: string }) => m.email)).toEqual(expect.arrayContaining([ADMIN, userEmail]));

    const grant = await api("/api/admin/members", admin, { method: "POST", body: { email: userEmail, allowed: true } });
    expect(grant.body.member).toMatchObject({ email: userEmail, allowed: true, allowedChangedBy: ADMIN });
    expect((await api("/api/session", user, { method: "POST" })).body).toMatchObject({
      allowed: true,
      managed: { routing: { tasks: { "full4.identify": { model: "gemini-3.5-flash-lite" } } } },
    });

    // Now the proxy forwards to the (mock) provider with the server's key.
    const ok = await aiCall(user);
    expect(ok.status).toBe(200);
    const answer = (await ok.json()) as { candidates: { content: { parts: { text: string }[] } }[] };
    expect(JSON.parse(answer.candidates[0]!.content.parts[0]!.text)).toMatchObject({ found: true });

    // ...and the request shows up in the usage report.
    const usage = await api("/api/admin/usage?days=7", admin);
    expect(usage.status).toBe(200);
    expect(usage.body.byUser.find((u: { email: string }) => u.email === userEmail)).toMatchObject({ requests: 1 });
    expect(usage.body.recent[0]).toMatchObject({ email: userEmail, model: "gemini-3.5-flash-lite", inputTokens: 1000, outputTokens: 200 });

    // Taking access away works straight away.
    await api("/api/admin/members", admin, { method: "POST", body: { email: userEmail, allowed: false } });
    expect((await aiCall(user)).status).toBe(403);
  });

  it("records scan times, the included AI's response times and feedback, and shows them to admins", async () => {
    const admin = await googleToken(ADMIN);
    const guest = { "X-Guest-Key": `metrics-${Date.now()}-${"k".repeat(30)}`, "Content-Type": "application/json" };
    const post = (path: string, body: unknown, method = "POST") => fetch(`${HOSTING}${path}`, { method, headers: guest, body: JSON.stringify(body) });

    const before = (await api("/api/admin/metrics?days=1", admin)).body;
    const okBefore = before.scans.find((r: { phase: string; level: number; via: string }) => r.phase === "quick" && r.level === 2 && r.via === "own")?.ok ?? 0;

    expect((await post("/api/metrics/scan", { phase: "quick", level: 2, via: "own", provider: "openai", outcome: "ok", durationMs: 8000 })).status).toBe(200);
    // A tagged request through the proxy (admins always have access) is timed per step and model.
    const ai = await fetch(`${HOSTING}/api/ai/gemini/v1beta/models/gemini-3.5-flash-lite:generateContent`, {
      method: "POST",
      headers: { Authorization: `Bearer ${admin}`, "Content-Type": "application/json", "x-cms-task": "full3.identify", "x-cms-attempt": "primary" },
      body: JSON.stringify(geminiRequest("You identify media")),
    });
    expect(ai.status).toBe(200);

    const saved = await post("/api/guides", {
      payload: { report: { media: { title: "Holes", creator: "Louis Sachar", mediaType: "book", year: "1998" } }, model: "gemini-3.8-flash", generatedAt: new Date().toISOString(), level: 4 },
    });
    const { id } = (await saved.json()) as { id: string };
    const fb = await post(`/api/guides/${id}/feedback`, { rating: "down", reasons: ["missed"], comment: `emulator ${id}` }, "PUT");
    expect(fb.status).toBe(200);

    const after = await api("/api/admin/metrics?days=1", admin);
    expect(after.status).toBe(200);
    const row = after.body.scans.find((r: { phase: string; level: number; via: string; provider: string }) => r.phase === "quick" && r.level === 2 && r.via === "own" && r.provider === "openai");
    expect(row.ok).toBeGreaterThan(okBefore);
    expect(row.time.count).toBeGreaterThanOrEqual(1);
    expect(after.body.requests).toEqual(expect.arrayContaining([expect.objectContaining({ task: "full3.identify", model: "gemini-3.5-flash-lite" })]));
    expect(after.body.feedback.recent).toEqual(
      expect.arrayContaining([expect.objectContaining({ guideId: id, rating: "down", reasons: ["missed"], title: "Holes", level: 4, own: true, signedIn: false })]),
    );
  });

  it("allows the app's origin to call the AI function directly (CORS), and no other", async () => {
    const preflight = await fetch(`${AI_FUNCTION}/gemini/v1beta/models/gemini-3.8-flash:generateContent`, {
      method: "OPTIONS",
      headers: { Origin: "http://127.0.0.1:5002", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type" },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:5002");

    const evil = await fetch(`${AI_FUNCTION}/gemini/v1beta/models/gemini-3.8-flash:generateContent`, {
      method: "POST",
      headers: { Origin: "https://evil.example", Authorization: `Bearer ${await googleToken(ADMIN)}` },
      body: JSON.stringify(geminiRequest("x")),
    });
    expect(evil.status).toBe(403);
    expect(evil.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("applies the photo size limits an admin saves", async () => {
    const admin = await googleToken(ADMIN);
    const photo = (kb: number) => ({ inlineData: { mimeType: "image/jpeg", data: Buffer.alloc(kb * 1024, 7).toString("base64") } });
    const aiCall = (...parts: unknown[]) =>
      fetch(`${HOSTING}/api/ai/gemini/v1beta/models/gemini-3.5-flash-lite:generateContent`, {
        method: "POST",
        headers: { Authorization: `Bearer ${admin}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ...geminiRequest("You identify media"), contents: [{ role: "user", parts: [...parts, { text: "cover" }] }] }),
      });

    const before = (await api("/api/admin/settings", admin)).body.settings;
    expect(before).toMatchObject({ maxImagesPerRequest: 1, maxImageKB: 1500, maxRequestKB: 4096 });
    try {
      expect((await aiCall(photo(600))).status).toBe(200);
      expect((await aiCall(photo(10), photo(10))).status).toBe(400);

      const saved = await api("/api/admin/settings", admin, { method: "PUT", body: { ...before, maxImagesPerRequest: 2, maxImageKB: 500 } });
      expect(saved.status).toBe(200);
      const tooBig = await aiCall(photo(600));
      expect(tooBig.status).toBe(413);
      expect(tooBig.headers.get("x-cms-error")).toBe("too_large");
      expect((await aiCall(photo(10), photo(10))).status).toBe(200);
    } finally {
      await api("/api/admin/settings", admin, { method: "PUT", body: before });
    }
  });

  it("stops a person at the daily spending limit", async () => {
    const userEmail = `spender-${Date.now()}@example.com`;
    const [admin, user] = await Promise.all([googleToken(ADMIN), googleToken(userEmail)]);
    await api("/api/session", user, { method: "POST" });
    await api("/api/admin/members", admin, { method: "POST", body: { email: userEmail, allowed: true } });
    const aiCall = () =>
      fetch(`${HOSTING}/api/ai/gemini/v1beta/models/gemini-3.5-flash-lite:generateContent`, {
        method: "POST",
        headers: { Authorization: `Bearer ${user}`, "Content-Type": "application/json" },
        body: JSON.stringify(geminiRequest("You identify media")),
      });

    const before = (await api("/api/admin/settings", admin)).body.settings;
    expect(before).toMatchObject({ dailySpendLimitUsd: 0.5, monthlySpendLimitUsd: 5, includedAiEnabled: true });
    try {
      // The mock answers with 1000 input and 200 output tokens: $0.10 + $0.20 a request at these prices.
      const prices = { ...before.prices, "gemini-3.5-flash-lite": { input: 100, output: 1000 } };
      expect((await api("/api/admin/settings", admin, { method: "PUT", body: { ...before, dailyRequestLimit: 0, prices } })).status).toBe(200);

      expect((await aiCall()).status).toBe(200); // $0.30 spent
      expect((await aiCall()).status).toBe(200); // started under $0.50, ends at $0.60
      const refused = await aiCall();
      expect(refused.status).toBe(429);
      expect(refused.headers.get("x-cms-error")).toBe("spend_limit");

      const member = (await api("/api/admin/members", admin)).body.members.find((m: { email: string }) => m.email === userEmail);
      expect(member.spendDayUsd).toBeCloseTo(0.6, 6);
      expect(member.spendMonthUsd).toBeCloseTo(0.6, 6);
    } finally {
      await api("/api/admin/settings", admin, { method: "PUT", body: before });
    }
  });

  it("rejects requests without a valid sign-in", async () => {
    expect((await fetch(`${HOSTING}/api/session`, { method: "POST" })).status).toBe(401);
    expect((await fetch(`${HOSTING}/api/session`, { method: "POST", headers: { Authorization: "Bearer not-a-real-token-at-all" } })).status).toBe(401);
  });
});
