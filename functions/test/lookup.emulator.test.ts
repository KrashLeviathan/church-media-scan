import { describe, expect, it } from "vitest";

// These run inside `firebase emulators:exec` (see scripts/test-with-emulators.mjs).
const HOSTING = "http://127.0.0.1:5002";
const FUNCTION = "http://127.0.0.1:5001/demo-church-media-scan/us-central1/lookup";

describe("lookup function (emulated)", () => {
  it("is reachable through the Hosting rewrite and returns normalized results", async () => {
    const res = await fetch(`${HOSTING}/api/lookup?q=lion%20witch%20wardrobe&type=book`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("max-age");
    const body = (await res.json()) as { results: { source: string; title: string }[] };
    expect(body.results.map((r) => r.source).sort()).toEqual(["googlebooks", "openlibrary"]);
    expect(body.results[0]!.title).toBe("The Lion, the Witch and the Wardrobe");
  });

  it("validates input", async () => {
    expect((await fetch(`${FUNCTION}`)).status).toBe(400);
    expect((await fetch(`${FUNCTION}?q=${"x".repeat(250)}`)).status).toBe(400);
    expect((await fetch(`${FUNCTION}?q=x`, { method: "POST" })).status).toBe(405);
  });

  it("degrades gracefully when one catalog fails", async () => {
    const res = await fetch(`${FUNCTION}?q=lion%20fail`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { sources: { name: string; ok: boolean }[] };
    expect(body.sources).toEqual([
      { name: "openlibrary", ok: true },
      { name: "googlebooks", ok: false },
    ]);
  });
});

describe("hosting (emulated)", () => {
  it("serves the app with strict security headers", async () => {
    const res = await fetch(`${HOSTING}/`);
    expect(res.status).toBe(200);
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).toContain("frame-ancestors 'none'");
    // Google sign-in: the popup helper script, Firebase Auth's APIs and profile photos.
    expect(csp).toContain("https://apis.google.com");
    expect(csp).toContain("https://identitytoolkit.googleapis.com");
    expect(csp).toContain("https://lh3.googleusercontent.com");
    // The sign-in popup must be able to talk back to the page that opened it.
    expect(res.headers.get("cross-origin-opener-policy")).toBe("same-origin-allow-popups");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("serves the SPA for shared-report links", async () => {
    const res = await fetch(`${HOSTING}/r`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<div id="root"></div>');
  });
});
