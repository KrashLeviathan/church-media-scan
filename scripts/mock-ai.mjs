// A stand-in for the AI providers' APIs, used as the included-AI proxy's upstream in emulator
// tests (AI_UPSTREAM_BASE_URL), so they never call a real provider or need a real key.
// Paths: /<provider>/<provider path>. Answers depend on which step of a scan the request is for.
import http from "node:http";
import { sampleIdentification, sampleReport } from "../web/src/lib/testFixtures.ts";

export const MOCK_AI_KEY = "test-included-key";

function kindOf(body) {
  if (body.includes("You research the content")) return "research";
  return body.includes("You identify") ? "identification" : "report";
}

const answer = (kind) =>
  kind === "research" ? "Research notes: Plugged In says ..." : JSON.stringify(kind === "identification" ? sampleIdentification : sampleReport);

function respond(provider, kind) {
  const searches = kind === "research" ? 2 : 0;
  if (provider === "anthropic") {
    return {
      id: "msg_mock", type: "message", role: "assistant", model: "mock", stop_reason: "end_turn", stop_sequence: null,
      content: [{ type: "text", text: answer(kind) }],
      usage: { input_tokens: 1000, output_tokens: 200, server_tool_use: { web_search_requests: searches } },
    };
  }
  if (provider === "openai") {
    return {
      status: "completed",
      output: [...Array(searches).fill({ type: "web_search_call", action: { query: "q" } }), { type: "message", content: [{ type: "output_text", text: answer(kind) }] }],
      usage: { input_tokens: 1000, output_tokens: 200 },
    };
  }
  return {
    candidates: [{
      content: { parts: [{ text: answer(kind) }] },
      finishReason: "STOP",
      ...(searches ? { groundingMetadata: { webSearchQueries: ["q1", "q2"], groundingChunks: [{ web: { uri: "https://www.pluggedin.com/x", title: "pluggedin.com" } }] } } : {}),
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
      const provider = (req.url ?? "").split("/")[1];
      const key = req.headers["x-api-key"] ?? req.headers["x-goog-api-key"] ?? (req.headers.authorization ?? "").replace(/^Bearer /, "");
      res.setHeader("content-type", "application/json");
      if (key !== MOCK_AI_KEY) {
        res.statusCode = 401;
        return res.end(JSON.stringify({ error: { message: "invalid key" } }));
      }
      const kind = kindOf(body);
      calls.push({ provider, kind, url: req.url });
      res.end(JSON.stringify(respond(provider, kind)));
    });
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const { port: actual } = server.address();
      resolve({ url: `http://127.0.0.1:${actual}`, calls, close: () => new Promise((r) => server.close(r)) });
    });
  });
}
