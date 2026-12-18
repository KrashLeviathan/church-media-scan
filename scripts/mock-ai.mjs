// A stand-in for the AI providers' APIs, used as the included-AI proxy's upstream in emulator
// tests (AI_UPSTREAM_BASE_URL), so they never call a real provider or need a real key.
// Paths: /<provider>/<provider path>. Answers depend on which step of a scan the request is for,
// and the research step's answer carries a web search and a cited page in each provider's own shape.
import http from "node:http";
import { mockWebSource as MOCK_SOURCE, sampleDecisionAnswers, sampleFollowUpAnswer, sampleIdentification, sampleQuickDraft, sampleReport } from "../web/src/lib/testFixtures.ts";

export const MOCK_AI_KEY = "test-included-key";

/** How long a slow step takes (see below). */
const SLOW_MS = 6000;

/** The endpoints the app's provider code calls, as the proxy forwards them. */
const ENDPOINTS = {
  anthropic: /^\/anthropic\/v1\/messages(\?beta=true)?$/,
  openai: /^\/openai\/v1\/responses$/,
  gemini: /^\/gemini\/v1beta\/(models\/[\w.-]+:generateContent|decisions)$/,
};

/** Which step of a scan a request is for, from its prompts. */
export function kindOf(body) {
  if (body.includes('"model":"gemini-decision-1"')) return "decisions";
  if (body.includes("follow-up questions")) return "followup";
  if (body.includes("You research the content")) return "research";
  if (body.includes("quick answers")) return "quick";
  return body.includes("You identify") ? "identification" : "report";
}

const ANSWERS = { identification: sampleIdentification, quick: sampleQuickDraft, report: sampleReport };
const answer = (kind) =>
  kind === "research"
    ? "Research notes: Plugged In says ..."
    : kind === "followup"
      ? JSON.stringify({ onTopic: true, answer: sampleFollowUpAnswer })
      : JSON.stringify(ANSWERS[kind]);

/** A provider-shaped answer for that step (also used by the functions' unit tests). */
export function respond(provider, kind) {
  // Gemini's Decisions API (fast mode): probabilities only, input tokens only.
  if (kind === "decisions") return { answers: sampleDecisionAnswers, usage: { total_input_tokens: 800, total_output_tokens: 0, total_tokens: 800 } };
  // Fast mode searches too, in the same request that writes its JSON answer.
  const research = kind === "research" || kind === "quick" || kind === "followup";
  if (provider === "anthropic") {
    const search = [
      { type: "server_tool_use", id: "srvtoolu_mock", name: "web_search", input: { query: "mock parents guide" } },
      {
        type: "web_search_tool_result",
        tool_use_id: "srvtoolu_mock",
        content: [{ type: "web_search_result", url: MOCK_SOURCE.url, title: MOCK_SOURCE.title, encrypted_content: "mock", page_age: null }],
      },
    ];
    const citations = [{ type: "web_search_result_location", url: MOCK_SOURCE.url, title: MOCK_SOURCE.title, encrypted_index: "mock", cited_text: "..." }];
    return {
      id: "msg_mock", type: "message", role: "assistant", model: "mock", stop_reason: "end_turn", stop_sequence: null,
      content: research ? [...search, { type: "text", text: answer(kind), citations }] : [{ type: "text", text: answer(kind) }],
      usage: { input_tokens: 1000, output_tokens: 200, server_tool_use: { web_search_requests: research ? 1 : 0 } },
    };
  }
  if (provider === "openai") {
    const annotations = research ? [{ type: "url_citation", url: MOCK_SOURCE.url, title: MOCK_SOURCE.title, start_index: 0, end_index: 10 }] : [];
    return {
      status: "completed",
      output: [
        ...(research ? [{ type: "web_search_call", id: "ws_mock", status: "completed", action: { type: "search", query: "mock parents guide" } }] : []),
        { type: "message", content: [{ type: "output_text", text: answer(kind), annotations }] },
      ],
      usage: { input_tokens: 1000, output_tokens: 200 },
    };
  }
  return {
    candidates: [{
      content: { parts: [{ text: answer(kind) }] },
      finishReason: "STOP",
      ...(research ? { groundingMetadata: { webSearchQueries: ["q1", "q2"], groundingChunks: [{ web: { uri: MOCK_SOURCE.url, title: MOCK_SOURCE.title } }] } } : {}),
    }],
    usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 150, thoughtsTokenCount: 50 },
  };
}

export function startMockAi(port = 0) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const url = req.url ?? "";
      const provider = url.split("/")[1];
      const key = req.headers["x-api-key"] ?? req.headers["x-goog-api-key"] ?? (req.headers.authorization ?? "").replace(/^Bearer /, "");
      res.setHeader("content-type", "application/json");
      const fail = (status, message) => {
        res.statusCode = status;
        res.end(JSON.stringify({ error: { message } }));
      };
      if (key !== MOCK_AI_KEY) return fail(401, "invalid key");
      if (!ENDPOINTS[provider]?.test(url)) return fail(404, `unknown endpoint ${url}`);
      if (provider === "anthropic" && !req.headers["anthropic-version"]) return fail(400, "anthropic-version header is required");
      // A model that has been retired, for testing fallbacks: any model name with "-retired" in it.
      if (/-retired/.test(url) || /"model":"[\w.-]*-retired[\w.-]*"/.test(body)) return fail(404, "model not found");
      const kind = kindOf(body);
      calls.push({ provider, kind, url });
      // Slow steps, for testing a background scan's busy screen and Cancel: a title with "Slowpoke" in
      // it is slow to research, one with "Sloth" slow to write up (or to answer, in a quick check).
      const slow = (kind === "research" && body.includes("Slowpoke")) || ((kind === "report" || kind === "quick") && body.includes("Sloth"));
      const send = () => !res.destroyed && res.end(JSON.stringify(respond(provider, kind)));
      if (!slow) return send();
      const timer = setTimeout(send, SLOW_MS);
      res.on("close", () => clearTimeout(timer));
    });
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const { port: actual } = server.address();
      resolve({ url: `http://127.0.0.1:${actual}`, calls, close: () => new Promise((r) => server.close(r)) });
    });
  });
}
