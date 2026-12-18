import { describe, expect, it } from "vitest";

// Background scans through the real deployed shape: `api` (via the Hosting rewrite) records the scan
// in the Firestore emulator, which starts the scanWorker function; its AI requests go to
// scripts/mock-ai.mjs. Runs inside `firebase emulators:exec` (scripts/test-with-emulators.mjs).
const HOSTING = "http://127.0.0.1:5002";
const AUTH = "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1";
const ADMIN = "admin@example.com";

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

/** Turns background scans on for admins, and back off afterwards (the e2e suite shares these emulators). */
async function withFlag<T>(admin: string, run: () => Promise<T>): Promise<T> {
  const { settings } = (await api("/api/admin/settings", admin)).body;
  const put = (backgroundScans: string) => api("/api/admin/settings", admin, { method: "PUT", body: { ...settings, features: { ...settings.features, backgroundScans } } });
  expect((await put("admins")).status).toBe(200);
  try {
    return await run();
  } finally {
    await put("off");
  }
}

async function waitFor(admin: string, id: string, until: (scan: any) => boolean, timeoutMs = 25_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const { body } = await api(`/api/scans/${id}`, admin);
    if (until(body.scan)) return body.scan;
    if (Date.now() > end) throw new Error(`scan didn't get there: ${JSON.stringify(body)}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

const identification = { found: true, title: "The Hobbit", creator: "J. R. R. Tolkien", mediaType: "book", year: "1937", isbn: "", confidence: "high", notes: "From the cover." };

describe("background scans (emulated)", () => {
  it("run on the server after the request returns, and save the guide to the owner's history", async () => {
    const admin = await googleToken(ADMIN);
    await api("/api/session", admin, { method: "POST" });
    await withFlag(admin, async () => {
      const started = await api("/api/scans", admin, { method: "POST", body: { level: 4, identification } });
      expect(started.status).toBe(201);
      expect(started.body.scan.status).toBe("queued");

      const done = await waitFor(admin, started.body.scan.id, (s) => s.status === "done" || s.status === "failed");
      expect(done).toMatchObject({ status: "done", level: 4 });
      const guide = await api(`/api/guides/${done.guideId}`, admin);
      expect(guide.body.payload).toMatchObject({ level: 4, report: { media: { title: expect.any(String) } } });
      const history = await api("/api/guides", admin);
      expect(history.body.guides.map((g: { id: string }) => g.id)).toContain(done.guideId);

      // Listed as a new result until opened.
      expect((await api("/api/scans", admin)).body.scans.map((s: { id: string }) => s.id)).toContain(done.id);
      await api(`/api/guides/${done.guideId}/keep`, admin, { method: "POST" });
      expect((await api("/api/scans", admin)).body.scans.map((s: { id: string }) => s.id)).not.toContain(done.id);

      // A quick check of a typed title.
      const quick = await api("/api/scans", admin, { method: "POST", body: { level: 2, typedQuery: "the hobbit" } });
      const checked = await waitFor(admin, quick.body.scan.id, (s) => s.status === "done" || s.status === "failed");
      expect(checked.status).toBe("done");
      expect((await api(`/api/guides/${checked.guideId}`, admin)).body.payload.report.kind).toBe("quick");
    });
    // With the flag off again, nobody can start one.
    expect((await api("/api/scans", admin, { method: "POST", body: { level: 4, identification } })).status).toBe(403);
  });
});
