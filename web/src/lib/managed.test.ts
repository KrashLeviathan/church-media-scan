import { describe, expect, it } from "vitest";
import { createManagedClient, MANAGED_KEY_PLACEHOLDER } from "./managed";
import type { ProviderId } from "./providers";
import { byoRouting } from "./routing";
import { identifyMedia } from "./scan";
import { sampleIdentification } from "./testFixtures";

const RESPONSES: Record<ProviderId, unknown> = {
  anthropic: {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-haiku-5-5",
    content: [{ type: "text", text: JSON.stringify(sampleIdentification) }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  },
  openai: { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(sampleIdentification) }] }] },
  gemini: { candidates: [{ content: { parts: [{ text: JSON.stringify(sampleIdentification) }] }, finishReason: "STOP" }] },
};

function recorder(response: Response | (() => Response)) {
  const calls: { url: string; headers: Headers }[] = [];
  const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), headers: new Headers(init?.headers) });
    return typeof response === "function" ? response() : response;
  }) as typeof fetch;
  return { calls, fetchImpl };
}

describe("included-AI client", () => {
  for (const provider of ["anthropic", "openai", "gemini"] as const) {
    it(`sends ${provider} requests to the proxy with the sign-in token and no key`, async () => {
      const { calls, fetchImpl } = recorder(() => new Response(JSON.stringify(RESPONSES[provider]), { status: 200, headers: { "content-type": "application/json" } }));
      const client = createManagedClient(provider, async () => "id-token-123", fetchImpl, "https://proxy.example/ai");
      const id = await identifyMedia(
        { provider, routing: byoRouting(provider, provider === "gemini" ? "gemini-3.5-flash-lite" : "some-model", "x"), apiKey: MANAGED_KEY_PLACEHOLDER, fetch: client.fetch },
        "full4.identify",
        { typedQuery: "lion witch wardrobe" },
      );
      expect(id.title).toBe(sampleIdentification.title);
      expect(calls).toHaveLength(1);
      const [call] = calls;
      expect(call!.url.startsWith(`https://proxy.example/ai/${provider}/`)).toBe(true);
      expect(call!.headers.get("authorization")).toBe("Bearer id-token-123");
      expect(call!.headers.get("x-api-key")).toBeNull();
      expect(call!.headers.get("x-goog-api-key")).toBeNull();
      expect([...call!.headers.values()].join(" ")).not.toContain(MANAGED_KEY_PLACEHOLDER);
    });
  }

  it("keeps the proxy's explanation when it refuses a request", async () => {
    const { fetchImpl } = recorder(
      () =>
        new Response(JSON.stringify({ error: { code: "not_allowed", message: "Ask an admin for access." } }), {
          status: 403,
          headers: { "content-type": "application/json", "x-cms-error": "not_allowed" },
        }),
    );
    const client = createManagedClient("gemini", async () => "t", fetchImpl, "/api/ai");
    await expect(
      identifyMedia({ provider: "gemini", routing: byoRouting("gemini", "gemini-3.5-flash-lite", "x"), apiKey: MANAGED_KEY_PLACEHOLDER, fetch: client.fetch }, "full4.identify", { typedQuery: "x" }),
    ).rejects.toThrow();
    expect(client.lastError()).toBe("Ask an admin for access.");
    // The proxy's own refusal: another model wouldn't get past it.
    expect(client.canFallBack()).toBe(false);
  });

  it("forgets the proxy's explanation once a later request succeeds", async () => {
    let busy = true;
    const { fetchImpl } = recorder(() => {
      if (!busy) return new Response(JSON.stringify(RESPONSES.gemini), { status: 200, headers: { "content-type": "application/json" } });
      busy = false;
      return new Response(JSON.stringify({ error: { code: 503, message: "Google is busy right now (HTTP 503). Try again in a minute." } }), {
        status: 503,
        headers: { "content-type": "application/json", "x-cms-error": "upstream_error" },
      });
    });
    const client = createManagedClient("gemini", async () => "t", fetchImpl, "/api/ai");
    await client.fetch("https://generativelanguage.googleapis.com/v1beta/models/m:generateContent", { method: "POST" });
    expect(client.lastError()).toMatch(/busy/);
    // The provider failed it: another model might do better.
    expect(client.canFallBack()).toBe(true);
    await client.fetch("https://generativelanguage.googleapis.com/v1beta/models/m:generateContent", { method: "POST" });
    expect(client.lastError()).toBeNull();
  });

  it("refuses to send anywhere but the provider it was made for", async () => {
    const client = createManagedClient("gemini", async () => "t", recorder(new Response("{}")).fetchImpl);
    await expect(client.fetch("https://evil.example/steal")).rejects.toThrow();
  });
});
