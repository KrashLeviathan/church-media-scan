// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createManagedClient } from "./managed";
import type { ProviderId } from "./providers";
import type { Routing } from "./routing";
import { analyzeMedia, askFollowUp, identifyMedia, quickCheck, type AiSettings } from "./scan";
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

/** What each provider answers: a web search during research (and fast mode), else the JSON the step asks for. */
function upstreamAnswer(provider: ProviderId, requestBody: string): unknown {
  if (provider === "gemini" && requestBody.includes('"model":"gemini-decision-1"')) {
    return { answers: sampleDecisionAnswers, usage: { total_input_tokens: 500, total_output_tokens: 0, total_tokens: 500 } };
  }
  const quick = requestBody.includes("quick answers");
  const followUp = requestBody.includes("follow-up questions");
  const research = quick || followUp || requestBody.includes("You research the content");
  const text = followUp
    ? JSON.stringify({ onTopic: true, answer: "Plugged In says it's mild." })
    : quick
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
      const [{ handleAiProxy, defaultSettings }, { loadConfig }, { MemoryStore }] = await Promise.all([load("aiProxy.ts"), load("config.ts"), load("store.ts")]);
      const forwarded: string[] = [];
      const config = loadConfig({ MANAGED_AI_PROVIDER: provider, ADMIN_EMAILS: "admin@example.com" });
      const deps = {
        config,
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
      // The server's default models for every level, as the session hands them to the app.
      const routing = config.defaultRouting as Routing;
      const settings: AiSettings = { provider, routing, apiKey: "included-ai-key", fetch: client.fetch, tagRequests: true };
      const image = { mediaType: "image/jpeg" as const, base64: "AAAA" };

      for (const level of [3, 4] as const) {
        await identifyMedia(settings, `full${level}.identify`, { image });
        const report = await analyzeMedia(settings, `full${level}.review`, sampleIdentification, [], "Review prompt");
        expect(report.value.media.title).toBe(sampleReport.media.title);
        expect(report.model).toBe(routing.tasks[`full${level}.review`].model);
      }
      const quick = await quickCheck(settings, 2, { image });
      expect(quick.model).toBe(routing.tasks["quick2.check"].model);
      expect(quick.value.media.title).toBe(sampleQuickDraft.media.title);
      expect(quick.value.sources).toEqual([]); // the fake search reports a query but no pages

      // Level 1: with Gemini, identify then the Decisions API; with the others, one search check.
      const quickest = await quickCheck(settings, 1, { image });

      // A background quick check from a photo: the page reads the cover, then the check gets only what it found.
      const read = await identifyMedia(settings, "quick2.identify", { image });
      const background = await quickCheck(settings, 2, { identification: read });
      expect(background.model).toBe(routing.tasks["quick2.check"].model);

      // A follow-up question about the guide, with the admin's default search limit, once the feature is on.
      await deps.store.saveSettings({ ...defaultSettings(config), features: { followUps: "admins" } });
      const followUp = await askFollowUp(settings, {
        report: sampleReport,
        guide: "g-0123456789abcdef",
        history: [{ question: "Is it scary?", answer: "A little." }],
        question: "Which scenes might I skip?",
        maxSearches: 2,
      });
      expect(followUp.model).toBe(routing.tasks["followup.answer"].model);
      expect(followUp.value.answer).toBe("Plugged In says it's mild.");

      expect(refusals).toEqual([]);
      // Two full guides of 3 requests, level 2's one request, level 1's two (Gemini) or one, the background
      // quick check's two, and the follow-up.
      expect(forwarded).toHaveLength(6 + 1 + (provider === "gemini" ? 2 : 1) + 2 + 1);
      if (provider === "gemini") {
        expect(quickest.value.method).toBe("decisions");
        expect(quickest.model).toBe("gemini-decision-1");
        expect(forwarded.at(-4)).toMatch(/\/v1beta\/decisions$/);
      } else {
        expect(quickest.value.method).toBe("search");
      }
      // The proxy recorded which task each request was for.
      const tasks = (deps.store as { events: { task: string | null }[] }).events.map((e) => e.task);
      expect(tasks).toEqual([
        "full3.identify", "full3.review", "full3.review",
        "full4.identify", "full4.review", "full4.review",
        "quick2.check",
        ...(provider === "gemini" ? ["quick1.identify", "quick1.decide"] : ["quick1.identify"]),
        "quick2.identify", "quick2.check",
        "followup.answer",
      ]);
    });
  }
});
