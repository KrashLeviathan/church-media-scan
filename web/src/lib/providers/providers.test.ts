import { describe, expect, it, vi } from "vitest";
import { byoRouting } from "../routing";
import * as scan from "../scan";
import { NotFoundError, QUICK_NO_SEARCH_CAVEAT, type AiSettings } from "../scan";
import { sampleDecisionAnswers, sampleIdentification, sampleQuickDraft, sampleReport } from "../testFixtures";
import { ProviderError } from "./types";

/**
 * These tests describe each provider with one identify model, an optional review model and an
 * optional decisions model, as a person's own key does; these wrappers turn them into routing.
 */
interface Simple {
  provider: AiSettings["provider"];
  model: string;
  reviewModel?: string;
  decisionModel?: string;
  apiKey: string;
}
const ai = (s: Simple, f?: typeof fetch): AiSettings => {
  const routing = byoRouting(s.provider, s.model, s.reviewModel?.trim() || s.model);
  routing.tasks["quick1.decide"].model = s.decisionModel ?? "";
  return { provider: s.provider, apiKey: s.apiKey, fetch: f, routing };
};
const identifyMedia = (s: Simple, input: { image?: typeof image; typedQuery?: string }, signal?: AbortSignal, f?: typeof fetch) =>
  scan.identifyMedia(ai(s, f), "full4.identify", input, signal);
const analyzeMedia = async (s: Simple, id: typeof sampleIdentification, catalog: [], prompt: string, signal?: AbortSignal, f?: typeof fetch) =>
  (await scan.analyzeMedia(ai(s, f), "full4.review", id, catalog, prompt, signal)).value;
const quickCheck = async (s: Simple, input: { image?: typeof image; typedQuery?: string }, signal?: AbortSignal, f?: typeof fetch) =>
  (await scan.quickCheck(ai(s, f), 1, input, signal)).value;

const image = { mediaType: "image/jpeg" as const, base64: "AAAA" };
const family = "Custom review prompt for the Smith family.";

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

const CITED = { title: "pluggedin.com", url: "https://www.pluggedin.com/book-reviews/the-lion-the-witch-and-the-wardrobe/" };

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

  it("researches with web search first, then writes the guide from the notes with the review model", async () => {
    const bodies: Record<string, any>[] = [];
    const f = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      return jsonResponse(
        body.tools
          ? {
              status: "completed",
              output: [
                { type: "web_search_call", status: "completed", action: { type: "search", query: "Narnia parents guide" } },
                { type: "message", content: [{ type: "output_text", text: "NOTES: Plugged In says ...", annotations: [{ type: "url_citation", ...CITED }] }] },
              ],
            }
          : { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(sampleReport) }] }] },
      );
    }) as unknown as typeof fetch;
    const report = await analyzeMedia({ ...settings, reviewModel: "gpt-5.5-pro" }, sampleIdentification, [], family, undefined, f);
    expect(report).toEqual(sampleReport);
    expect(bodies).toHaveLength(2);
    const [research, write] = bodies;
    expect(research!.model).toBe("gpt-5.5-pro");
    expect(research!.tools).toEqual([{ type: "web_search" }]);
    expect(research!.text).toBeUndefined();
    expect(research!.input[0].content[0].text).toContain("LGBTQ characters");
    expect(write!.model).toBe("gpt-5.5-pro");
    expect(write!.tools).toBeUndefined();
    expect(write!.text.format.type).toBe("json_schema");
    expect(write!.input[0].content[0].text).toContain("<research_notes>\nNOTES: Plugged In says");
    // Research keeps medium reasoning and a search budget; writing up the notes uses low reasoning.
    expect(research!.reasoning).toEqual({ effort: "medium" });
    expect(research!.max_tool_calls).toBe(6);
    expect(write!.reasoning).toEqual({ effort: "low" });
  });

  it("sends low reasoning effort for identification, but none to non-reasoning models", async () => {
    const ok = { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(sampleIdentification) }] }] };
    const a = captureFetch(ok);
    await identifyMedia(settings, { typedQuery: "x" }, undefined, a.f);
    expect(JSON.parse(String(a.calls[0]!.init.body)).reasoning).toEqual({ effort: "low" });
    const b = captureFetch(ok);
    await identifyMedia({ ...settings, model: "gpt-4.1-mini" }, { typedQuery: "x" }, undefined, b.f);
    expect(JSON.parse(String(b.calls[0]!.init.body)).reasoning).toBeUndefined();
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

  const researched = {
    candidates: [
      {
        content: { parts: [{ text: "NOTES: Plugged In says ..." }] },
        finishReason: "STOP",
        groundingMetadata: {
          webSearchQueries: ["Lion Witch Wardrobe parents guide"],
          groundingChunks: [{ web: { uri: CITED.url, title: CITED.title } }, { web: { uri: "javascript:alert(1)", title: "bad" } }],
        },
      },
    ],
  };
  const written = { candidates: [{ content: { parts: [{ text: JSON.stringify(sampleReport) }] }, finishReason: "STOP" }] };
  const twoStep = (research: unknown = researched, researchStatus = 200) => {
    const calls: { url: string; init: RequestInit; body: Record<string, any> }[] = [];
    const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      calls.push({ url: String(input), init: init ?? {}, body });
      return body.tools ? jsonResponse(research, researchStatus) : jsonResponse(written);
    }) as unknown as typeof fetch;
    return { f, calls };
  };

  it("researches with Google Search, then writes the guide; key in a header, sources kept", async () => {
    const { f, calls } = twoStep();
    const report = await analyzeMedia({ ...settings, reviewModel: "gemini-3.8-flash" }, sampleIdentification, [], family, undefined, f);
    expect(report).toEqual(sampleReport); // includes the cited source, minus the javascript: link
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(c.url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent");
      expect(headerValue(c.init, "x-goog-api-key")).toBe("AIza-test");
    }
    const [research, write] = calls;
    expect(research!.body.tools).toEqual([{ googleSearch: {} }]);
    expect(research!.body.generationConfig).toEqual({ thinkingConfig: { thinkingLevel: "medium" } });
    expect(research!.body.contents[0].parts[0].text).toContain("Goodreads content warnings");
    expect(write!.body.tools).toBeUndefined();
    expect(write!.body.generationConfig.responseMimeType).toBe("application/json");
    expect(write!.body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: "low" });
    expect(write!.body.systemInstruction.parts[0].text).toContain("Smith family");
    expect(write!.body.systemInstruction.parts[0].text).toContain("Required by the app");
    expect(write!.body.contents[0].parts[0].text).toContain("<research_notes>");
  });

  it("retries without a thinking level when the model rejects it", async () => {
    const bodies: Record<string, any>[] = [];
    const f = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      return body.generationConfig?.thinkingConfig
        ? jsonResponse({ error: { code: 400, message: "Thinking level is not supported for this model." } }, 400)
        : jsonResponse({ candidates: [{ content: { parts: [{ text: JSON.stringify(sampleIdentification) }] }, finishReason: "STOP" }] });
    }) as unknown as typeof fetch;
    await expect(identifyMedia(settings, { typedQuery: "x" }, undefined, f)).resolves.toEqual(sampleIdentification);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]!.generationConfig.thinkingConfig).toEqual({ thinkingLevel: "low" });
    expect(bodies[1]!.generationConfig).toEqual({ responseMimeType: "application/json", responseJsonSchema: bodies[0]!.generationConfig.responseJsonSchema });
  });

  it("leaves thinking alone on pre-Gemini-3 models", async () => {
    const { f, calls } = captureFetch({ candidates: [{ content: { parts: [{ text: JSON.stringify(sampleIdentification) }] }, finishReason: "STOP" }] });
    await identifyMedia({ ...settings, model: "gemini-2.5-flash" }, { typedQuery: "x" }, undefined, f);
    expect(JSON.parse(String(calls[0]!.init.body)).generationConfig.thinkingConfig).toBeUndefined();
  });

  it("doesn't treat notes as research when the model ran no searches", async () => {
    const { f } = twoStep({ candidates: [{ content: { parts: [{ text: "From memory: nothing to note." }] } }] });
    const report = await analyzeMedia(settings, sampleIdentification, [], family, undefined, f);
    expect(report.confidence).toBe("low");
    expect(report.sources).toEqual([]);
    expect(report.contentAreas.find((a) => a.category === "Language")!.level).toBe("unknown");
  });

  it("falls back to a review without search when the key has no search quota", async () => {
    const quota = { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "You exceeded your current quota, please check your plan and billing details." } };
    const { f, calls } = twoStep(quota, 429);
    const report = await analyzeMedia(settings, sampleIdentification, [], family, undefined, f);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.body.tools).toBeUndefined();
    expect(calls[1]!.body.contents[0].parts.at(-1).text).toContain("Web research is not available");
    expect(report.confidence).toBe("low");
    expect(report.caveats).toContain("Web search wasn't available");
    expect(report.sources).toEqual([]);
  });

  it("shows the provider's quota message, without the key, when the fallback fails too", async () => {
    const { f, calls } = captureFetch({ error: { message: "Quota exceeded for key AIza-test. Check billing." } }, 429);
    const err = await analyzeMedia(settings, sampleIdentification, [], family, undefined, f).catch((e) => e);
    expect(calls).toHaveLength(2);
    expect(err).toMatchObject({ kind: "rate_limit" });
    expect(err.message).toContain("Check billing.");
    expect(err.message).not.toContain("AIza-test");
  });

  it("explains depleted prepay credit instead of a bare HTTP 402", async () => {
    const { f, calls } = captureFetch({ error: { code: 402, message: "Your prepayment credits are depleted.", status: "RESOURCE_EXHAUSTED" } }, 402);
    const err = await analyzeMedia(settings, sampleIdentification, [], family, undefined, f).catch((e) => e);
    expect(calls).toHaveLength(1);
    expect(err).toMatchObject({ kind: "billing" });
    expect(err.message).toContain("prepayment credits are depleted");
  });

  it("lists usable Gemini models for the autocomplete, with the key in a header", async () => {
    const { f, calls } = captureFetch({
      models: [
        { name: "models/gemini-3.5-flash-lite", supportedGenerationMethods: ["generateContent", "countTokens"] },
        { name: "models/gemini-3.1-flash-image", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemini-embedding-2", supportedGenerationMethods: ["embedContent"] },
        { name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] },
        { name: "models/imagen-5", supportedGenerationMethods: ["predict"] },
      ],
    });
    const { PROVIDERS } = await import("./index");
    await expect(PROVIDERS.gemini.listModels!({ apiKey: "AIza-test", model: "", fetch: f })).resolves.toEqual([
      "gemini-3.5-flash-lite",
      "gemini-3.8-flash",
    ]);
    expect(calls[0]!.url).not.toContain("AIza");
    expect(headerValue(calls[0]!.init, "x-goog-api-key")).toBe("AIza-test");
  });

  it("does not search during identification", async () => {
    const { f, calls } = captureFetch({ candidates: [{ content: { parts: [{ text: JSON.stringify(sampleIdentification) }] } }] });
    await identifyMedia(settings, { typedQuery: "x" }, undefined, f);
    expect(JSON.parse(String(calls[0]!.init.body)).tools).toBeUndefined();
  });

  it("rejects answers that don't match the schema", async () => {
    const { f } = captureFetch({ candidates: [{ content: { parts: [{ text: JSON.stringify({ title: "x" }) }] } }] });
    await expect(analyzeMedia(settings, sampleIdentification, [], family, undefined, f)).rejects.toMatchObject({ kind: "bad_output" });
  });

  it("retries a transient 503 (model overloaded) and then succeeds", async () => {
    vi.useFakeTimers();
    try {
      let n = 0;
      const f = vi.fn(async () =>
        ++n < 3
          ? jsonResponse({ error: { code: 503, status: "UNAVAILABLE", message: "The model is overloaded." } }, 503)
          : jsonResponse({ candidates: [{ content: { parts: [{ text: JSON.stringify(sampleReport) }] }, finishReason: "STOP" }] }),
      ) as unknown as typeof fetch;
      const pending = analyzeMedia(settings, sampleIdentification, [], family, undefined, f);
      await vi.runAllTimersAsync();
      await expect(pending).resolves.toMatchObject({ media: sampleReport.media });
      expect(f).toHaveBeenCalledTimes(4); // two 503s, then research and writing
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives a clear 'unavailable' error when 503s persist", async () => {
    vi.useFakeTimers();
    try {
      const { f, calls } = captureFetch({ error: { code: 503, status: "UNAVAILABLE" } }, 503);
      const pending = analyzeMedia(settings, sampleIdentification, [], family, undefined, f).catch((e) => e);
      await vi.runAllTimersAsync();
      const err = await pending;
      expect(err).toMatchObject({ kind: "unavailable" });
      expect(err.message).toContain("try again");
      expect(calls).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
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

  it("researches with web search (resuming paused turns), then writes the guide", async () => {
    const search = { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: { query: "Narnia parents guide" } };
    const results = {
      type: "web_search_tool_result",
      tool_use_id: "srvtoolu_1",
      content: [{ type: "web_search_result", url: "https://example.org/other", title: "Other", encrypted_content: "x", page_age: null }],
    };
    const cited = {
      type: "text",
      text: "Plugged In notes no profanity.",
      citations: [{ type: "web_search_result_location", url: CITED.url, title: CITED.title, encrypted_index: "x", cited_text: "..." }],
    };
    const responses = [
      { ...message(""), content: [search], stop_reason: "pause_turn", container: { id: "container_1", expires_at: "2030-01-01T00:00:00Z" } },
      { ...message(""), content: [results, { type: "text", text: "NOTES: " }, cited] },
      message(JSON.stringify(sampleReport)),
    ];
    const bodies: Record<string, unknown>[] = [];
    const f = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return jsonResponse(responses[bodies.length - 1]);
    }) as unknown as typeof fetch;
    await expect(analyzeMedia(settings, sampleIdentification, [], family, undefined, f)).resolves.toEqual(sampleReport);
    expect(bodies).toHaveLength(3);
    expect(bodies[0]!.tools).toEqual([{ type: "web_search_20260318", name: "web_search", max_uses: 6 }]);
    expect((bodies[0]!.output_config as Record<string, unknown>).format).toBeUndefined();
    expect((bodies[0]!.output_config as Record<string, unknown>).effort).toBe("medium");
    expect(bodies[0]!.container).toBeUndefined();
    const resumed = bodies[1]!;
    expect(resumed.container).toBe("container_1");
    expect((resumed.messages as unknown[]).at(-1)).toMatchObject({ role: "assistant", content: [search] });
    const write = bodies[2]!;
    expect(write.tools).toBeUndefined();
    expect((write.output_config as Record<string, any>).format.type).toBe("json_schema");
    expect((write.output_config as Record<string, any>).effort).toBe("low");
    expect(JSON.stringify(write.messages)).toContain("NOTES: Plugged In notes no profanity.");
  });

  it("uses the basic search tool on older models and none for identification", async () => {
    const { f, calls } = captureFetch(message(JSON.stringify(sampleReport)));
    await analyzeMedia({ ...settings, model: "claude-haiku-4-5" }, sampleIdentification, [], family, undefined, f);
    expect(JSON.parse(String(calls[0]!.init.body)).tools[0].type).toBe("web_search_20250305");
    const id = captureFetch(message(JSON.stringify(sampleIdentification)));
    await identifyMedia(settings, { typedQuery: "x" }, undefined, id.f);
    expect(JSON.parse(String(id.calls[0]!.init.body)).tools).toBeUndefined();
    expect(JSON.parse(String(id.calls[0]!.init.body)).output_config.effort).toBe("low");
  });

  it("gives up after repeated pauses", async () => {
    const { f, calls } = captureFetch(message("", "pause_turn"));
    await expect(analyzeMedia(settings, sampleIdentification, [], family, undefined, f)).rejects.toMatchObject({ kind: "truncated" });
    expect(calls).toHaveLength(5);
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

describe("fast mode (quick check)", () => {
  const quickText = JSON.stringify(sampleQuickDraft);

  it("Gemini: one request with the photo, Google Search and the JSON schema, on the identify model", async () => {
    const { f, calls } = captureFetch({
      candidates: [
        {
          content: { parts: [{ text: quickText }] },
          finishReason: "STOP",
          groundingMetadata: { webSearchQueries: ["narnia parents guide"], groundingChunks: [{ web: { uri: CITED.url, title: CITED.title } }] },
        },
      ],
    });
    const settings = { provider: "gemini" as const, model: "gemini-3.5-flash-lite", reviewModel: "gemini-3.8-flash", apiKey: "AIza-test" };
    const report = await quickCheck(settings, { image }, undefined, f);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain("/models/gemini-3.5-flash-lite:generateContent");
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.tools).toEqual([{ googleSearch: {} }]);
    expect(body.generationConfig.responseMimeType).toBe("application/json");
    expect(body.generationConfig.responseJsonSchema.properties.questions.required).toEqual(["lgbtq", "nudity", "selfHarm", "mocksFaith"]);
    expect(body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: "low" });
    expect(body.contents[0].parts[0]).toEqual({ inlineData: { mimeType: "image/jpeg", data: "AAAA" } });
    expect(body.systemInstruction.parts[0].text).toContain("A wrong \"no\" is the worst mistake");
    expect(report.kind).toBe("quick");
    expect(report.sources).toEqual([CITED]);
    expect(report.questions.lgbtq.answer).toBe("no");
  });

  it("Gemini: answers from memory, and says so, when the key has no search quota", async () => {
    const bodies: Record<string, any>[] = [];
    const f = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      if (body.tools) return jsonResponse({ error: { message: "Search quota exceeded" } }, 429);
      return jsonResponse({ candidates: [{ content: { parts: [{ text: quickText }] }, finishReason: "STOP" }] });
    }) as unknown as typeof fetch;
    const report = await quickCheck({ provider: "gemini", model: "gemini-3.5-flash-lite", apiKey: "AIza-test" }, { typedQuery: "narnia" }, undefined, f);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]!.tools).toBeUndefined();
    expect(report.confidence).toBe("low");
    expect(report.caveats.startsWith(QUICK_NO_SEARCH_CAVEAT)).toBe(true);
    expect(report.questions.lgbtq.answer).toBe("unsure");
  });

  it("tells the parent when nothing could be identified", async () => {
    const { f } = captureFetch({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ ...sampleQuickDraft, found: false }) }] }, finishReason: "STOP" }],
    });
    await expect(quickCheck({ provider: "gemini", model: "gemini-3.5-flash-lite", apiKey: "AIza-test" }, { image }, undefined, f)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("OpenAI: web search capped at a few calls, with a strict schema", async () => {
    const { f, calls } = captureFetch({
      status: "completed",
      output: [
        { type: "web_search_call", status: "completed", action: { type: "search", query: "narnia parents guide" } },
        { type: "message", content: [{ type: "output_text", text: quickText, annotations: [{ type: "url_citation", ...CITED }] }] },
      ],
    });
    const report = await quickCheck({ provider: "openai", model: "gpt-5.4-mini", apiKey: "sk-test" }, { image }, undefined, f);
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.model).toBe("gpt-5.4-mini");
    expect(body.tools).toEqual([{ type: "web_search" }]);
    expect(body.max_tool_calls).toBe(3);
    expect(body.text.format).toMatchObject({ type: "json_schema", strict: true, name: "quick_check" });
    expect(body.reasoning).toEqual({ effort: "low" });
    expect(report.sources).toEqual([CITED]);
  });

  it("Anthropic: web search capped at a few uses, structured output, sources from the search results", async () => {
    const { f, calls } = captureFetch({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "claude-haiku-5-5",
      content: [
        { type: "server_tool_use", id: "s1", name: "web_search", input: { query: "narnia parents guide" } },
        { type: "web_search_tool_result", tool_use_id: "s1", content: [{ type: "web_search_result", url: CITED.url, title: CITED.title, encrypted_content: "x" }] },
        { type: "text", text: quickText },
      ],
      stop_reason: "end_turn",
      usage: { input_tokens: 1, output_tokens: 1 },
    });
    const report = await quickCheck({ provider: "anthropic", model: "claude-haiku-5-5", apiKey: "sk-ant-test" }, { image }, undefined, f);
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.model).toBe("claude-haiku-5-5");
    expect(body.tools[0]).toMatchObject({ name: "web_search", max_uses: 3 });
    expect(body.output_config).toMatchObject({ effort: "low", format: { type: "json_schema" } });
    expect(report.sources).toEqual([CITED]);
    expect(report.levels.violence.level).toBe("moderate");
  });

  describe("Gemini with the Decisions API", () => {
    const settings = { provider: "gemini" as const, model: "gemini-3.5-flash-lite", decisionModel: "gemini-decision-1", apiKey: "AIza-test" };
    const identified = { candidates: [{ content: { parts: [{ text: JSON.stringify(sampleIdentification) }] }, finishReason: "STOP" }] };

    function routed(decisions: () => Response) {
      const calls: { url: string; body: Record<string, any>; key: string | null }[] = [];
      const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = JSON.parse(String(init?.body));
        calls.push({ url, body, key: new Headers(init?.headers).get("x-goog-api-key") });
        if (url.endsWith("/v1beta/decisions")) return decisions();
        if (body.tools) {
          return jsonResponse({ candidates: [{ content: { parts: [{ text: quickText }] }, finishReason: "STOP", groundingMetadata: { webSearchQueries: ["q"] } }] });
        }
        return jsonResponse(identified);
      }) as unknown as typeof fetch;
      return { f, calls };
    }

    it("identifies with the identify model, then asks the decisions model about that title, as text", async () => {
      const { f, calls } = routed(() => jsonResponse({ answers: sampleDecisionAnswers, usage: { total_input_tokens: 900, total_output_tokens: 0 } }));
      const report = await quickCheck(settings, { image }, undefined, f);
      expect(calls.map((c) => c.url)).toEqual([
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
        "https://generativelanguage.googleapis.com/v1beta/decisions",
      ]);
      const { body, key } = calls[1]!;
      expect(key).toBe("AIza-test");
      expect(Object.keys(body)).toEqual(["model", "input", "questions"]);
      expect(body.model).toBe("gemini-decision-1");
      expect(body.input).toEqual([{ type: "text", text: expect.stringContaining('The work: "The Lion, the Witch and the Wardrobe" by C. S. Lewis (1950), a book.') }]);
      expect(Object.keys(body.questions)).toEqual(["lgbtq", "nudity", "selfHarm", "mocksFaith", "violence", "sex", "language", "substances", "occult", "age", "faith"]);
      expect(body.questions.lgbtq.type).toBe("noul");
      expect(body.questions.violence).toMatchObject({ type: "score", criteria: expect.arrayContaining([expect.stringMatching(/^None/)]) });
      expect(body.questions.age.type).toBe("choice");
      expect(report.method).toBe("decisions");
      expect(report.levels.violence.level).toBe("moderate");
    });

    it("falls back to the search check when the key can't use the decisions model", async () => {
      const { f, calls } = routed(() => jsonResponse({ error: { message: "not found" } }, 404));
      const report = await quickCheck(settings, { image }, undefined, f);
      expect(calls).toHaveLength(3);
      expect(calls[2]!.body.tools).toEqual([{ googleSearch: {} }]);
      expect(report.method).toBe("search");
    });

    it("falls back on an answer in an unexpected shape too", async () => {
      const { f } = routed(() => jsonResponse({ answers: { lgbtq: { type: "noul", noul: 7 } } }));
      expect((await quickCheck(settings, { image }, undefined, f)).method).toBe("search");
    });

    it("doesn't fall back when the key itself is rejected", async () => {
      const { f, calls } = routed(() => jsonResponse({}, 403));
      await expect(quickCheck(settings, { image }, undefined, f)).rejects.toMatchObject({ kind: "auth" });
      expect(calls).toHaveLength(2);
    });

    it("tells the parent when the cover can't be identified, without asking the decisions model", async () => {
      const notFound = { candidates: [{ content: { parts: [{ text: JSON.stringify({ ...sampleIdentification, found: false }) }] }, finishReason: "STOP" }] };
      const f = vi.fn(async () => jsonResponse(notFound)) as unknown as typeof fetch;
      await expect(quickCheck(settings, { image }, undefined, f)).rejects.toBeInstanceOf(NotFoundError);
      expect(f).toHaveBeenCalledTimes(1);
    });
  });
});
