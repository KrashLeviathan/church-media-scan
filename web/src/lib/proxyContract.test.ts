// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createManagedClient } from "./managed";
import type { ProviderId } from "./providers";
import { analyzeMedia, identifyMedia, quickCheck } from "./scan";
import { sampleDecisionAnswers, sampleIdentification, sampleQuickDraft, sampleReport } from "./testFixtures";

/**
 * The included-AI proxy (functions/src/aiProxy.ts) forwards only the request fields the app sends.
 * This runs a whole scan, with each provider's real request code, through the proxy's own checks,
 * so a change to either side that would break the included AI fails here.
 *
 * The functions code is loaded by path at run time (it isn't part of the web app's TypeScript
 * project, which has no Node types), hence the untyped dynamic imports.
 */
const FUNCTIONS = new URL("../../../functions/src/", import.meta.url).href;
type Any = any;
const load = (file: string): Promise<Any> => import(/* @vite-ignore */ `${FUNCTIONS}${file}`);

const MODELS: Record<ProviderId, { model: string; reviewModel: string }> = {
  anthropic: { model: "claude-haiku-5-5", reviewModel: "claude-opus-5-5" },
  openai: { model: "gpt-5.4-mini", reviewModel: "gpt-5.5" },
  gemini: { model: "gemini-3.5-flash-lite", reviewModel: "gemini-3.8-flash" },
};

/** What each provider answers: a web search during research (and fast mode), else the JSON the step asks for. */
function upstreamAnswer(provider: ProviderId, requestBody: string): unknown {
  if (provider === "gemini" && requestBody.includes('"model":"gemini-decision-1"')) {
    return { answers: sampleDecisionAnswers, usage: { total_input_tokens: 500, total_output_tokens: 0, total_tokens: 500 } };
  }
  const quick = requestBody.includes("quick answers");
  const research = quick || requestBody.includes("You research the content");
  const text = quick
    ? JSON.stringify(sampleQuickDraft)
    : research
      ? "Research notes: Plugged In says ..."
      : JSON.stringify(requestBody.includes("You identify") ? sampleIdentification : sampleReport);
  if (provider === "anthropic") {
    return {
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "x",
      content: [...(research ? [{ type: "server_tool_use", id: "s1", name: "web_search", input: { query: "q" } }] : []), { type: "text", text }],
      stop_reason: "end_turn",
      usage: { input_tokens: 1, output_tokens: 1 },
    };
  }
  if (provider === "openai") {
    return {
      status: "completed",
      output: [...(research ? [{ type: "web_search_call", action: { query: "q" } }] : []), { type: "message", content: [{ type: "output_text", text }] }],
      usage: { input_tokens: 1, output_tokens: 1 },
    };
  }
  return {
    candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP", ...(research ? { groundingMetadata: { webSearchQueries: ["q"] } } : {}) }],
    usageMetadata: { promptTokenCount: 1 },
  };
}

describe("the app's requests pass the included-AI proxy's checks", () => {
  for (const provider of ["anthropic", "openai", "gemini"] as const) {
    it(provider, async () => {
      const [{ handleAiProxy }, { loadConfig }, { MemoryStore }] = await Promise.all([load("aiProxy.ts"), load("config.ts"), load("store.ts")]);
      const { model, reviewModel } = MODELS[provider];
      const forwarded: string[] = [];
      const deps = {
        config: loadConfig({ MANAGED_AI_PROVIDER: provider, MANAGED_AI_MODEL: model, MANAGED_AI_REVIEW_MODEL: reviewModel, ADMIN_EMAILS: "admin@example.com" }),
        apiKey: "server-key",
        store: new MemoryStore(),
        verify: async () => ({ uid: "u1", email: "admin@example.com", email_verified: true, firebase: { sign_in_provider: "google.com" } }),
        fetch: async (url: string, init: { body: string }) => {
          forwarded.push(url);
          return new Response(JSON.stringify(upstreamAnswer(provider, init.body)), { status: 200, headers: { "content-type": "application/json" } });
        },
      };

      const refusals: string[] = [];
      // The browser side of the proxy, as the app uses it, sending to the proxy handler in-process.
      const toProxy = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const headers: Record<string, string> = {};
        new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
        const res = await handleAiProxy(
          { method: init?.method ?? "GET", path: url.pathname, query: url.search.slice(1), headers, rawBody: Buffer.from(String(init?.body ?? "")) },
          deps,
        );
        if (res.status !== 200) refusals.push(`${res.status} ${res.body}`);
        return new Response(res.body, { status: res.status, headers: res.headers });
      }) as typeof fetch;
      const client = createManagedClient(provider, async () => "x".repeat(40), toProxy, "https://proxy.test");
      const settings = { provider, model, reviewModel, apiKey: "included-ai-key", fetch: client.fetch };

      await identifyMedia(settings, { image: { mediaType: "image/jpeg", base64: "AAAA" } });
      const report = await analyzeMedia(settings, sampleIdentification, [], "Review prompt");
      const quick = await quickCheck(settings, { image: { mediaType: "image/jpeg", base64: "AAAA" } });

      // Gemini's fast mode: identify, then the Decisions API, as the app sends it with the included AI.
      const decided = provider === "gemini" ? await quickCheck({ ...settings, decisionModel: "gemini-decision-1" }, { image: { mediaType: "image/jpeg", base64: "AAAA" } }) : null;

      expect(refusals).toEqual([]);
      // identify, research, write the guide; fast mode's one request; and for Gemini, identify + decisions.
      expect(forwarded).toHaveLength(provider === "gemini" ? 6 : 4);
      expect(report.media.title).toBe(sampleReport.media.title);
      expect(quick.media.title).toBe(sampleQuickDraft.media.title);
      expect(quick.sources).toEqual([]); // the fake search reports a query but no pages
      if (decided) {
        expect(decided.method).toBe("decisions");
        expect(forwarded.at(-1)).toMatch(/\/v1beta\/decisions$/);
      }
    });
  }
});
