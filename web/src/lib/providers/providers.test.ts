import { describe, expect, it, vi } from "vitest";
import { analyzeMedia, identifyMedia } from "../scan";
import { sampleIdentification, sampleReport } from "../testFixtures";
import { ProviderError } from "./types";

const image = { mediaType: "image/jpeg" as const, base64: "AAAA" };
const family = { childAge: 9, tradition: "general" as const };

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function captureFetch(body: unknown, status = 200) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const merged: RequestInit = input instanceof Request ? { method: input.method, headers: input.headers, body: await input.text(), ...init } : (init ?? {});
    calls.push({ url, init: merged });
    return jsonResponse(body, status);
  });
  return { f: f as unknown as typeof fetch, calls };
}

function headerValue(init: RequestInit, name: string): string | null {
  return new Headers(init.headers).get(name);
}

describe("OpenAI provider", () => {
  const settings = { provider: "openai" as const, model: "gpt-5.5", apiKey: "sk-test-openai" };

  it("sends a strict json_schema request with the image and store:false", async () => {
    const { f, calls } = captureFetch({
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(sampleIdentification) }] }],
    });
    const result = await identifyMedia(settings, { image }, undefined, f);
    expect(result).toEqual(sampleIdentification);
    expect(calls[0]!.url).toBe("https://api.openai.com/v1/responses");
    expect(headerValue(calls[0]!.init, "authorization")).toBe("Bearer sk-test-openai");
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.store).toBe(false);
    expect(body.text.format).toMatchObject({ type: "json_schema", strict: true, name: "identification" });
    expect(body.input[0].content[0]).toEqual({ type: "input_image", image_url: "data:image/jpeg;base64,AAAA" });
  });

  it("maps 401 to a friendly auth error without leaking the key", async () => {
    const { f } = captureFetch({ error: { message: "Incorrect API key sk-test-openai" } }, 401);
    const err = await identifyMedia(settings, { typedQuery: "x" }, undefined, f).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.kind).toBe("auth");
    expect(err.message).not.toContain("sk-test");
  });

  it("surfaces refusals", async () => {
    const { f } = captureFetch({ status: "completed", output: [{ type: "message", content: [{ type: "refusal", refusal: "no" }] }] });
    await expect(identifyMedia(settings, { typedQuery: "x" }, undefined, f)).rejects.toMatchObject({ kind: "refused" });
  });
});

describe("Gemini provider", () => {
  const settings = { provider: "gemini" as const, model: "gemini-flash-latest", apiKey: "AIza-test" };

  it("puts the key in a header, not the URL, and validates output", async () => {
    const { f, calls } = captureFetch({ candidates: [{ content: { parts: [{ text: JSON.stringify(sampleReport) }] }, finishReason: "STOP" }] });
    const report = await analyzeMedia(settings, sampleIdentification, [], family, undefined, f);
    expect(report).toEqual(sampleReport);
    expect(calls[0]!.url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent");
    expect(calls[0]!.url).not.toContain("AIza");
    expect(headerValue(calls[0]!.init, "x-goog-api-key")).toBe("AIza-test");
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.generationConfig.responseMimeType).toBe("application/json");
    expect(body.systemInstruction.parts[0].text).toContain("aged 9");
  });

  it("rejects answers that don't match the schema", async () => {
    const { f } = captureFetch({ candidates: [{ content: { parts: [{ text: JSON.stringify({ title: "x" }) }] } }] });
    await expect(analyzeMedia(settings, sampleIdentification, [], family, undefined, f)).rejects.toMatchObject({ kind: "bad_output" });
  });

  it("refuses odd model names (no path injection)", async () => {
    const { f } = captureFetch({});
    await expect(identifyMedia({ ...settings, model: "../../x" }, { typedQuery: "x" }, undefined, f)).rejects.toBeInstanceOf(ProviderError);
  });
});

describe("Anthropic provider", () => {
  const settings = { provider: "anthropic" as const, model: "claude-opus-5-5", apiKey: "sk-ant-test" };
  const message = (text: string, stop_reason = "end_turn") => ({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: [{ type: "text", text }],
    stop_reason,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  });

  it("calls the Messages API from the browser with structured output and fallbacks", async () => {
    const { f, calls } = captureFetch(message(JSON.stringify(sampleIdentification)));
    const result = await identifyMedia(settings, { image }, undefined, f);
    expect(result).toEqual(sampleIdentification);
    const { url, init } = calls[0]!;
    expect(url).toContain("https://api.anthropic.com/v1/messages");
    expect(headerValue(init, "authorization")).toBe("Bearer sk-ant-test");
    expect(headerValue(init, "anthropic-dangerous-direct-browser-access")).toBe("true");
    expect(headerValue(init, "anthropic-beta")).toContain("server-side-fallback-2026-07-01");
    const body = JSON.parse(String(init.body));
    expect(body.fallbacks).toBe("default");
    expect(body.output_config.format.type).toBe("json_schema");
    expect(body.messages[0].content[0]).toMatchObject({ type: "image", source: { type: "base64", data: "AAAA" } });
  });

  it("omits fallbacks for models that don't support them", async () => {
    const { f, calls } = captureFetch(message(JSON.stringify(sampleIdentification)));
    await identifyMedia({ ...settings, model: "claude-haiku-5-5" }, { typedQuery: "x" }, undefined, f);
    expect(JSON.parse(String(calls[0]!.init.body)).fallbacks).toBeUndefined();
  });

  it("handles refusals", async () => {
    const { f } = captureFetch(message("", "refusal"));
    await expect(identifyMedia(settings, { typedQuery: "x" }, undefined, f)).rejects.toMatchObject({ kind: "refused" });
  });

  it("maps auth errors", async () => {
    const { f } = captureFetch({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, 401);
    await expect(identifyMedia(settings, { typedQuery: "x" }, undefined, f)).rejects.toMatchObject({ kind: "auth" });
  });
});
