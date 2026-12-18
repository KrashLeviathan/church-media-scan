import { beforeEach, describe, expect, it, vi } from "vitest";
import { capFollowUpSearches, DEFAULT_SIZE_LIMITS, DEFAULT_SPEND_LIMITS, defaultSettings, errorBody, followUpKey, handleAiProxy, upstreamMessage, type ProxyDeps } from "./aiProxy.js";
import { loadConfig } from "./config.js";
import { DEFAULT_FOLLOW_UP_LIMITS } from "./features.js";
import type { DecodedToken, HttpRequest } from "./http.js";
import { MemoryStore } from "./store.js";
import { DEFAULT_PRICES } from "./usage.js";

const NOW = new Date("2026-12-12T15:00:00Z");
const FOLLOW_UPS = { features: { followUps: "off" as const, backgroundScans: "off" as const }, ...DEFAULT_FOLLOW_UP_LIMITS };
const ORIGIN = "https://churchmediascan.com";

const TOKENS: Record<string, DecodedToken> = {
  "token-admin-xxxxxxxxxxxxxxxx": { uid: "u0", email: "Admin@Example.com", email_verified: true, firebase: { sign_in_provider: "google.com" } },
  "token-alice-xxxxxxxxxxxxxxxx": { uid: "u1", email: "alice@example.com", email_verified: true, firebase: { sign_in_provider: "google.com" } },
  "token-bob-xxxxxxxxxxxxxxxxxx": { uid: "u2", email: "bob@example.com", email_verified: true, firebase: { sign_in_provider: "google.com" } },
  "token-password-xxxxxxxxxxxxx": { uid: "u3", email: "carol@example.com", email_verified: true, firebase: { sign_in_provider: "password" } },
};

const anthropicResponse = {
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-haiku-5-5",
  content: [{ type: "text", text: "{}" }],
  stop_reason: "end_turn",
  usage: { input_tokens: 1000, output_tokens: 500, server_tool_use: { web_search_requests: 2 } },
};

let store: MemoryStore;
let upstream: ReturnType<typeof vi.fn>;
let deps: ProxyDeps;

function request(over: Partial<HttpRequest> & { body?: unknown; token?: string } = {}): HttpRequest {
  const { body = { model: "claude-haiku-5-5", max_tokens: 99_999, messages: [] }, token = "token-alice-xxxxxxxxxxxxxxxx", ...rest } = over;
  return {
    method: "POST",
    path: "/anthropic/v1/messages",
    query: "beta=true",
    headers: {
      origin: ORIGIN,
      authorization: `Bearer ${token}`,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "server-side-fallback-2026-07-01",
      "x-api-key": "placeholder-from-browser",
    },
    rawBody: Buffer.from(JSON.stringify(body)),
    ...rest,
  };
}

beforeEach(async () => {
  store = new MemoryStore();
  await store.setAllowed("alice@example.com", true, "admin@example.com", NOW);
  upstream = vi.fn(async () => new Response(JSON.stringify(anthropicResponse), { status: 200, headers: { "content-type": "application/json" } }));
  deps = {
    config: loadConfig({
      ADMIN_EMAILS: "admin@example.com",
      MANAGED_AI_PROVIDER: "anthropic",
      MANAGED_AI_MODEL: "claude-haiku-5-5",
      MANAGED_AI_REVIEW_MODEL: "claude-opus-5-5",
      DAILY_REQUEST_LIMIT: "3",
    }),
    apiKey: "sk-ant-server-key",
    store,
    verify: async (t) => {
      const d = TOKENS[t];
      if (!d) throw new Error("bad token");
      return d;
    },
    fetch: upstream as unknown as typeof fetch,
    now: () => NOW,
  };
});

describe("AI proxy", () => {
  it("forwards an allowed request with the server's key and records usage", async () => {
    const res = await handleAiProxy(request(), deps);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual(anthropicResponse);
    expect(res.headers["Access-Control-Allow-Origin"]).toBe(ORIGIN);

    const [url, init] = upstream.mock.calls[0]!;
    expect(url).toBe("https://api.anthropic.com/v1/messages?beta=true");
    expect(init.headers["x-api-key"]).toBe("sk-ant-server-key");
    expect(init.headers["anthropic-beta"]).toBe("server-side-fallback-2026-07-01");
    expect(JSON.stringify(init.headers)).not.toContain("token-alice");
    // Output is capped.
    expect(JSON.parse(init.body).max_tokens).toBe(16_000);

    expect(store.events).toHaveLength(1);
    expect(store.events[0]).toMatchObject({ email: "alice@example.com", model: "claude-haiku-5-5", inputTokens: 1000, outputTokens: 500, searches: 2 });
    // 1000 × $0.10/M + 500 × $0.50/M + 2 × $0.01
    expect(store.events[0]!.costUsd).toBeCloseTo(0.02035, 6);
    const alice = await store.getMember("alice@example.com");
    expect(alice).toMatchObject({ requests: 1, usageDay: "2026-12-12", usageDayRequests: 1 });
  });

  it("works through the Hosting rewrite path too", async () => {
    const res = await handleAiProxy(request({ path: "/api/ai/anthropic/v1/messages" }), deps);
    expect(res.status).toBe(200);
  });

  it("answers CORS preflights for the app's origin only", async () => {
    const ok = await handleAiProxy(request({ method: "OPTIONS", headers: { origin: ORIGIN, "access-control-request-headers": "authorization,x-stainless-os" } }), deps);
    expect(ok.status).toBe(204);
    expect(ok.headers["Access-Control-Allow-Headers"]).toBe("authorization,x-stainless-os");
    const bad = await handleAiProxy(request({ headers: { origin: "https://evil.example", authorization: "Bearer token-alice-xxxxxxxxxxxxxxxx" } }), deps);
    expect(bad.status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("requires a Google sign-in", async () => {
    expect((await handleAiProxy(request({ headers: { origin: ORIGIN } }), deps)).status).toBe(401);
    expect((await handleAiProxy(request({ token: "token-unknown-xxxxxxxxxxxx" }), deps)).status).toBe(401);
    const pw = await handleAiProxy(request({ token: "token-password-xxxxxxxxxxxxx" }), deps);
    expect(pw.status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("refuses people who haven't been given access, and tells them to ask an admin", async () => {
    const res = await handleAiProxy(request({ token: "token-bob-xxxxxxxxxxxxxxxxxx" }), deps);
    expect(res.status).toBe(403);
    expect(res.headers["x-cms-error"]).toBe("not_allowed");
    expect(JSON.parse(res.body).error.message).toMatch(/ask an admin/i);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("always lets admins through, even without a member record or under the limit", async () => {
    for (let i = 0; i < 5; i++) {
      expect((await handleAiProxy(request({ token: "token-admin-xxxxxxxxxxxxxxxx" }), deps)).status).toBe(200);
    }
  });

  it("enforces the daily limit (admins can change it in settings)", async () => {
    for (let i = 0; i < 3; i++) expect((await handleAiProxy(request(), deps)).status).toBe(200);
    const limited = await handleAiProxy(request(), deps);
    expect(limited.status).toBe(429);
    expect(limited.headers["x-cms-error"]).toBe("daily_limit");

    await store.saveSettings({ dailyRequestLimit: 10, prices: {}, ...DEFAULT_SIZE_LIMITS, ...DEFAULT_SPEND_LIMITS, includedAiEnabled: true, routing: deps.config.defaultRouting, ...FOLLOW_UPS });
    expect((await handleAiProxy(request(), deps)).status).toBe(200);
    // No price configured for this model any more: the request is recorded as unpriced.
    expect(store.events.at(-1)!.costUsd).toBeNull();

    // A new day resets the count.
    await store.saveSettings({ dailyRequestLimit: 3, prices: {}, ...DEFAULT_SIZE_LIMITS, ...DEFAULT_SPEND_LIMITS, includedAiEnabled: true, routing: deps.config.defaultRouting, ...FOLLOW_UPS });
    deps.now = () => new Date("2026-12-13T00:00:01Z");
    expect((await handleAiProxy(request(), deps)).status).toBe(200);
  });

  it("stops each person at the daily and monthly spending limits, but not admins", async () => {
    // Each request costs $0.02035 (see the first test). No request-count limit here.
    await store.saveSettings({ dailyRequestLimit: 0, prices: DEFAULT_PRICES, ...DEFAULT_SIZE_LIMITS, dailySpendLimitUsd: 0.05, monthlySpendLimitUsd: 0.1, includedAiEnabled: true, routing: deps.config.defaultRouting, ...FOLLOW_UPS });
    const statuses = async (n: number, token?: string) => {
      const out: number[] = [];
      for (let i = 0; i < n; i++) out.push((await handleAiProxy(request({ token }), deps)).status);
      return out;
    };
    // $0, $0.02, $0.04 spent before each: the third crosses $0.05 but was allowed to start.
    expect(await statuses(4)).toEqual([200, 200, 200, 429]);
    const refused = await handleAiProxy(request(), deps);
    expect(refused.headers["x-cms-error"]).toBe("spend_limit");
    expect(JSON.parse(refused.body).error.message).toMatch(/today's \$0\.05/);
    expect(await statuses(3, "token-admin-xxxxxxxxxxxxxxxx")).toEqual([200, 200, 200]);

    // A new day: the daily limit starts again, the month's spending ($0.061) carries on.
    deps.now = () => new Date("2026-12-13T09:00:00Z");
    expect(await statuses(3)).toEqual([200, 200, 429]);
    const monthly = await handleAiProxy(request(), deps);
    expect(JSON.parse(monthly.body).error.message).toMatch(/this month's \$0\.10.*on the 1st/);
    expect(await store.getMember("alice@example.com")).toMatchObject({ spendDay: "2026-12-13", spendMonth: "2026-12" });

    // A new month starts again.
    deps.now = () => new Date("2027-01-01T00:00:01Z");
    expect(await statuses(1)).toEqual([200]);
  });

  it("counts requests for a model with no price at a fixed estimate toward the spending limits", async () => {
    await store.saveSettings({ dailyRequestLimit: 0, prices: {}, ...DEFAULT_SIZE_LIMITS, dailySpendLimitUsd: 0.12, monthlySpendLimitUsd: 5, includedAiEnabled: true, routing: deps.config.defaultRouting, ...FOLLOW_UPS });
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await handleAiProxy(request(), deps)).status);
    // $0, $0.05, $0.10 counted before each: the fourth is refused.
    expect(statuses).toEqual([200, 200, 200, 429]);
    // The reported cost still says "no price", rather than passing the estimate off as a real cost.
    expect(store.events.map((e) => e.costUsd)).toEqual([null, null, null]);
    const alice = await store.getMember("alice@example.com");
    expect(alice?.costUsd).toBe(0);
    expect(alice?.spendDayUsd).toBeCloseTo(0.15, 6);

    // A failed request costs nothing, priced or not.
    upstream.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: "busy" } }), { status: 503 }));
    expect((await handleAiProxy(request({ token: "token-admin-xxxxxxxxxxxxxxxx" }), deps)).status).toBe(503);
    expect((await store.getMember("admin@example.com"))?.spendDayUsd).toBe(0);
  });

  it("only allows the configured provider, endpoints, models and tools", async () => {
    const cases: [Partial<HttpRequest> & { body?: unknown }, number][] = [
      [{ path: "/openai/v1/responses", query: "" }, 400],
      [{ path: "/anthropic/v1/models" }, 400],
      [{ path: "/anthropic/v1/messages/batches" }, 400],
      [{ body: { model: "claude-fable-5-2", max_tokens: 10, messages: [] } }, 400],
      [{ body: { model: "claude-haiku-5-5", max_tokens: 10, messages: [], stream: true } }, 400],
      [{ body: { model: "claude-haiku-5-5", max_tokens: 10, messages: [], tools: [{ type: "code_execution_20260521", name: "x" }] } }, 400],
      [{ rawBody: Buffer.from("not json") }, 400],
      [{ method: "GET" }, 405],
      [{ path: "/nope" }, 404],
    ];
    for (const [over, status] of cases) {
      expect((await handleAiProxy(request(over), deps)).status, JSON.stringify(over)).toBe(status);
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it("only allows the request fields and settings the app sends", async () => {
    const base = { model: "claude-haiku-5-5", max_tokens: 10, messages: [] };
    const anthropic: [unknown, number][] = [
      [{ ...base, output_config: { effort: "low", format: { type: "json_schema", schema: {} } }, fallbacks: "default", container: "c1" }, 200],
      [{ ...base, thinking: { type: "enabled", budget_tokens: 10_000 } }, 400],
      [{ ...base, mcp_servers: [] }, 400],
      [{ ...base, service_tier: "priority" }, 400],
      [{ ...base, output_config: { effort: "max" } }, 400],
      [{ ...base, output_config: { effort: "low", task_budget: 1 } }, 400],
      [{ ...base, fallbacks: [{ model: "claude-fable-5-2" }] }, 400],
      [{ ...base, tools: { type: "web_search_20260318" } }, 400],
    ];
    for (const [body, status] of anthropic) {
      const res = await handleAiProxy(request({ body, token: "token-admin-xxxxxxxxxxxxxxxx" }), deps);
      expect(res.status, JSON.stringify(body)).toBe(status);
    }
    expect(upstream).toHaveBeenCalledTimes(1);

    const openai = { ...deps, config: loadConfig({ MANAGED_AI_PROVIDER: "openai" }) };
    const o = (extra: Record<string, unknown>) =>
      handleAiProxy(request({ path: "/openai/v1/responses", query: "", body: { model: "gpt-5.5", input: [], ...extra } }), openai);
    expect((await o({ reasoning: { effort: "medium" }, text: { format: { type: "json_schema" } }, instructions: "x" })).status).toBe(200);
    for (const extra of [{ service_tier: "priority" }, { conversation: "conv_1" }, { prompt: { id: "pmpt_1" } }, { previous_response_id: "r" }, { background: true }, { reasoning: { effort: "high" } }, { reasoning: { effort: "low", summary: "detailed" } }, { text: { verbosity: "high" } }]) {
      expect((await o(extra)).status, JSON.stringify(extra)).toBe(400);
    }

    const gemini = { ...deps, config: loadConfig({ MANAGED_AI_PROVIDER: "gemini" }) };
    const g = (extra: Record<string, unknown>) =>
      handleAiProxy(request({ path: "/gemini/v1beta/models/gemini-3.8-flash:generateContent", query: "", body: { contents: [], ...extra } }), gemini);
    expect((await g({ generationConfig: { responseMimeType: "application/json", responseJsonSchema: {}, thinkingConfig: { thinkingLevel: "low" } }, systemInstruction: {} })).status).toBe(200);
    for (const extra of [
      { cachedContent: "cachedContents/abc" },
      { generationConfig: { maxOutputTokens: 1_000_000 } },
      { generationConfig: { thinkingConfig: { thinkingBudget: 32_768 } } },
      { generationConfig: { thinkingConfig: { thinkingLevel: "high" } } },
      { tools: [{ codeExecution: {} }] },
    ]) {
      expect((await g(extra)).status, JSON.stringify(extra)).toBe(400);
    }
  });

  it("turns away people without access before reading the request", async () => {
    const res = await handleAiProxy(request({ token: "token-bob-xxxxxxxxxxxxxxxxxx", rawBody: Buffer.from("not json") }), deps);
    expect(res.status).toBe(403);
    expect(res.headers["x-cms-error"]).toBe("not_allowed");
  });

  it("copes with huge arrays, and forwards only a well-formed anthropic-version", async () => {
    const many = { model: "claude-haiku-5-5", max_tokens: 10, messages: [{ role: "user", content: new Array(1_500_000).fill(0) }] }; // 3 MB, under the size limits
    expect((await handleAiProxy(request({ body: many }), deps)).status).toBe(200);
    await handleAiProxy(request({ headers: { authorization: "Bearer token-alice-xxxxxxxxxxxxxxxx", "anthropic-version": "2023-06-01\u0000x" } }), deps);
    expect(upstream.mock.calls[1]![1].headers["anthropic-version"]).toBe("2023-06-01");
  });

  it("caps web searches", async () => {
    await handleAiProxy(
      request({ body: { model: "claude-opus-5-5", max_tokens: 100, messages: [], tools: [{ type: "web_search_20260318", name: "web_search", max_uses: 50 }] } }),
      deps,
    );
    expect(JSON.parse(upstream.mock.calls[0]![1].body).tools[0].max_uses).toBe(8);
  });

  it("refuses everyone, admins too, while an admin has switched the included AI off", async () => {
    await store.saveSettings({ ...defaultSettings(deps.config), includedAiEnabled: false });
    for (const token of ["token-alice-xxxxxxxxxxxxxxxx", "token-admin-xxxxxxxxxxxxxxxx"]) {
      const res = await handleAiProxy(request({ token }), deps);
      expect(res.status).toBe(503);
      expect(res.headers["x-cms-error"]).toBe("switched_off");
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it("allows every model in the admin's routing, fallbacks included, and records the task each request was for", async () => {
    const routing = structuredClone(deps.config.defaultRouting);
    routing.tasks["full4.review"] = { model: "claude-opus-5-5", fallback: "claude-sonnet-4-6" };
    routing.globalFallback = "claude-haiku-4-5";
    await store.saveSettings({ ...defaultSettings(deps.config), routing });
    const tagged = (model: string, headers: Record<string, string>) => {
      const r = request({ body: { model, max_tokens: 10, messages: [] } });
      return handleAiProxy({ ...r, headers: { ...r.headers, ...headers } }, deps);
    };
    expect((await tagged("claude-sonnet-4-6", { "x-cms-task": "full4.review", "x-cms-attempt": "fallback" })).status).toBe(200);
    expect(
      (await tagged("claude-haiku-4-5", { "x-cms-task": "full4.review", "x-cms-attempt": "global", "x-cms-prior-failure": "claude-sonnet-4-6 bad_output" })).status,
    ).toBe(200);
    // Not in the routing.
    expect((await tagged("claude-sonnet-4-5", {})).status).toBe(400);
    // Malformed tags are ignored, not refused.
    expect((await tagged("claude-haiku-4-5", { "x-cms-task": "nope", "x-cms-prior-failure": "x; drop" })).status).toBe(200);
    expect(store.events.map((e) => [e.task, e.attempt, e.priorFailure])).toEqual([
      ["full4.review", "fallback", null],
      ["full4.review", "global", { model: "claude-sonnet-4-6", reason: "Answer not in the expected shape" }],
      [null, null, null],
    ]);
  });

  it("says so when no key is configured", async () => {
    const res = await handleAiProxy(request(), { ...deps, apiKey: undefined });
    expect(res.status).toBe(503);
    expect(res.headers["x-cms-error"]).toBe("not_configured");
  });

  it("turns a rejected server key into an admin problem, not 'check your key'", async () => {
    upstream.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: "invalid x-api-key" } }), { status: 401 }));
    const res = await handleAiProxy(request(), deps);
    expect(res.status).toBe(502);
    expect(res.headers["x-cms-error"]).toBe("upstream_auth");
    expect(res.body).not.toContain("sk-ant-server-key");
  });

  it("replaces provider errors with its own message in the provider's shape, keeping the status and Retry-After", async () => {
    const leaky = "Quota exceeded for quota metric 'Generate requests' of service 'generativelanguage.googleapis.com' for consumer 'project_number:123456789012'.";
    const logged: unknown[] = [];
    deps.log = (message, data) => logged.push({ message, data });
    upstream.mockResolvedValueOnce(
      new Response(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: `Overloaded. ${leaky}` } }), { status: 529, headers: { "retry-after": "5" } }),
    );
    const res = await handleAiProxy(request(), deps);
    expect(res.status).toBe(529);
    expect(res.headers["Retry-After"]).toBe("5");
    expect(res.headers["x-cms-error"]).toBe("upstream_error");
    expect(res.body).not.toContain("123456789012");
    expect(JSON.parse(res.body)).toEqual({
      type: "error",
      error: { type: "overloaded_error", message: "Anthropic is busy right now (HTTP 529). Try again in a minute." },
    });
    expect(store.events[0]).toMatchObject({ status: 529, costUsd: 0 });
    // Admins can still find the provider's own words in the logs, but never the request.
    expect(logged).toEqual([
      { message: "upstream error", data: { provider: "anthropic", model: "claude-haiku-5-5", status: 529, type: "overloaded_error", message: `Overloaded. ${leaky}` } },
    ]);

    const gemini = { ...deps, config: loadConfig({ MANAGED_AI_PROVIDER: "gemini" }) };
    upstream.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 429, message: leaky, status: "RESOURCE_EXHAUSTED" } }), { status: 429 }));
    const g = await handleAiProxy(request({ path: "/gemini/v1beta/models/gemini-3.8-flash:generateContent", query: "", body: { contents: [] } }), gemini);
    expect(g.status).toBe(429);
    expect(JSON.parse(g.body)).toEqual({
      error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "The included AI has reached Google's rate limit or quota (HTTP 429). Try again in a few minutes, or use your own API key." },
    });

    const openai = { ...deps, config: loadConfig({ MANAGED_AI_PROVIDER: "openai" }) };
    upstream.mockResolvedValueOnce(new Response("<html>Bad gateway</html>", { status: 502, headers: { "content-type": "text/html" } }));
    const o = await handleAiProxy(request({ path: "/openai/v1/responses", query: "", body: { model: "gpt-5.5", input: [] } }), openai);
    expect(o.status).toBe(502);
    expect(o.headers["Content-Type"]).toMatch(/^application\/json/);
    expect(JSON.parse(o.body)).toEqual({ error: { type: "server_error", param: null, code: null, message: "OpenAI is busy right now (HTTP 502). Try again in a minute." } });
  });

  it("has a message for each kind of provider failure", () => {
    expect(upstreamMessage("gemini", 400)).toMatch(/^Google couldn't handle this request \(HTTP 400\)/);
    expect(upstreamMessage("openai", 402)).toMatch(/OpenAI account needs attention.*Tell an admin/);
    expect(upstreamMessage("anthropic", 404)).toMatch(/doesn't recognise the included AI's model.*Tell an admin/);
    expect(upstreamMessage("gemini", 503)).toBe("Google is busy right now (HTTP 503). Try again in a minute.");
    expect(errorBody("gemini", 500, "x")).toEqual({ error: { code: 500, message: "x", status: "INTERNAL" } });
    expect(errorBody("anthropic", 500, "x")).toEqual({ type: "error", error: { type: "api_error", message: "x" } });
  });

  it("handles OpenAI and Gemini routes", async () => {
    const openai = { ...deps, config: loadConfig({ MANAGED_AI_PROVIDER: "openai" }) };
    upstream.mockResolvedValueOnce(new Response(JSON.stringify({ status: "completed", output: [], usage: { input_tokens: 5, output_tokens: 5 } })));
    const o = await handleAiProxy(request({ path: "/openai/v1/responses", query: "", body: { model: "gpt-5.5", input: [], store: true } }), openai);
    expect(o.status).toBe(200);
    const [oUrl, oInit] = upstream.mock.calls[0]!;
    expect(oUrl).toBe("https://api.openai.com/v1/responses");
    expect(oInit.headers.Authorization).toBe("Bearer sk-ant-server-key");
    expect(JSON.parse(oInit.body).store).toBe(false);

    const gemini = { ...deps, config: loadConfig({ MANAGED_AI_PROVIDER: "gemini" }) };
    upstream.mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [], usageMetadata: { promptTokenCount: 1 } })));
    const g = await handleAiProxy(request({ path: "/gemini/v1beta/models/gemini-3.8-flash:generateContent", query: "", body: { contents: [], tools: [{ googleSearch: {} }] } }), gemini);
    expect(g.status).toBe(200);
    expect(upstream.mock.calls[1]![1].headers["x-goog-api-key"]).toBe("sk-ant-server-key");
    const badModel = await handleAiProxy(request({ path: "/gemini/v1beta/models/gemini-ultra:generateContent", query: "", body: { contents: [] } }), gemini);
    expect(badModel.status).toBe(400);
  });

  it("allows Gemini's Decisions API for fast mode: the decisions model, text input and a few questions only", async () => {
    const gemini = { ...deps, config: loadConfig({ MANAGED_AI_PROVIDER: "gemini" }) };
    const decide = (body: unknown) => handleAiProxy(request({ path: "/gemini/v1beta/decisions", query: "", body }), gemini);
    const questions = { lgbtq: { type: "noul", instructions: "Any LGBTQ characters?" }, violence: { type: "score", instructions: "How violent?", criteria: ["none", "lots"] } };
    upstream.mockResolvedValueOnce(
      new Response(JSON.stringify({ answers: {}, usage: { total_input_tokens: 2000, total_output_tokens: 0, total_tokens: 2000 } })),
    );
    const ok = await decide({ model: "gemini-decision-1", input: [{ type: "text", text: "The Hobbit" }], questions });
    expect(ok.status).toBe(200);
    expect(upstream.mock.calls[0]![0]).toBe("https://generativelanguage.googleapis.com/v1beta/decisions");
    expect(upstream.mock.calls[0]![1].headers["x-goog-api-key"]).toBe("sk-ant-server-key");
    // Usage is input tokens only, priced like any other model.
    const usage = (await store.usageReport("2026-12-01", 10)).recent[0]!;
    expect(usage).toMatchObject({ model: "gemini-decision-1", inputTokens: 2000, outputTokens: 0 });
    expect(usage.costUsd).toBeCloseTo(0.0002);

    const refused = await Promise.all([
      decide({ model: "gemini-3.5-flash-lite", input: "x", questions }), // not the decisions model
      decide({ model: "gemini-decision-1", input: [{ type: "image", data: "AAAA", mime_type: "image/jpeg" }], questions }),
      decide({ model: "gemini-decision-1", input: [{ type: "text", text: "x", uri: "https://example.com/a.pdf" }], questions }),
      decide({ model: "gemini-decision-1", input: "x", questions: {} }),
      decide({ model: "gemini-decision-1", input: "x", questions: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`q${i}`, { type: "noul" }])) }),
      decide({ model: "gemini-decision-1", input: "x", questions: { q: { type: "essay" } } }),
      decide({ model: "gemini-decision-1", input: "x", questions, generationConfig: {} }),
    ]);
    expect(refused.map((r) => r.status)).toEqual([400, 400, 400, 400, 400, 400, 400]);
    // The decisions model can't be used for anything else, and other providers have none.
    const misuse = await handleAiProxy(request({ path: "/gemini/v1beta/models/gemini-decision-1:generateContent", query: "", body: { contents: [] } }), gemini);
    expect(misuse.status).toBe(400);
    expect(loadConfig({ MANAGED_AI_PROVIDER: "openai" }).defaultRouting.tasks["quick1.decide"].model).toBe("");
    expect(upstream).toHaveBeenCalledTimes(1);

    // The admin's routing decides which decisions models are allowed: one taken out is refused.
    const routing = structuredClone(gemini.config.defaultRouting);
    routing.tasks["quick1.decide"] = { model: "gemini-decision-2", fallback: "" };
    await store.saveSettings({ ...defaultSettings(gemini.config), routing });
    const off = await decide({ model: "gemini-decision-1", input: "The Hobbit", questions });
    expect(off.status).toBe(400);
    expect(JSON.parse(off.body).error.message).toContain("can't use the model");
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  describe("size limits", () => {
    /** Base64 for `kb` KB of image data. */
    const b64 = (kb: number) => Buffer.alloc(kb * 1024, 7).toString("base64");
    const anthropicImage = (kb: number, mediaType = "image/jpeg") => ({ type: "image", source: { type: "base64", media_type: mediaType, data: b64(kb) } });
    const withContent = (...content: unknown[]) => request({ body: { model: "claude-haiku-5-5", max_tokens: 10, messages: [{ role: "user", content }] } });

    it("forwards one normal photo", async () => {
      const res = await handleAiProxy(withContent(anthropicImage(300), { type: "text", text: "Identify this cover." }), deps);
      expect(res.status).toBe(200);
    });

    it("refuses extra photos, large photos, other types and non-inline attachments, without using up the daily count", async () => {
      const cases: [HttpRequest, number, RegExp][] = [
        [withContent(anthropicImage(10), anthropicImage(10)), 400, /one photo at a time/],
        [withContent(anthropicImage(1501)), 413, /too large.*1500 KB/],
        [withContent(anthropicImage(10, "image/gif")), 400, /JPEG, PNG or WebP/],
        [withContent({ type: "image", source: { type: "url", url: "https://example.com/x.jpg" } }), 400, /inline/],
        [withContent({ type: "document", source: { type: "base64", media_type: "application/pdf", data: "AAAA" } }), 400, /Only photos/],
        // Hidden deeper in the request, e.g. in a tool result, still counts.
        [withContent(anthropicImage(10), { type: "tool_result", tool_use_id: "t", content: [anthropicImage(10)] }), 400, /one photo/],
        [withContent({ type: "text", text: "x".repeat(4097 * 1024) }), 413, /request is too large.*4096 KB/],
      ];
      for (const [req, status, message] of cases) {
        const res = await handleAiProxy(req, deps);
        expect(res.status, String(message)).toBe(status);
        expect(JSON.parse(res.body).error.message).toMatch(message);
      }
      expect(upstream).not.toHaveBeenCalled();
      expect((await store.getMember("alice@example.com"))?.usageDayRequests ?? 0).toBe(0);
    });

    it("uses the limits an admin sets", async () => {
      await store.saveSettings({ dailyRequestLimit: 0, prices: {}, maxImagesPerRequest: 2, maxImageKB: 600, maxRequestKB: 2048, ...DEFAULT_SPEND_LIMITS, includedAiEnabled: true, routing: deps.config.defaultRouting, ...FOLLOW_UPS });
      expect((await handleAiProxy(withContent(anthropicImage(500), anthropicImage(500)), deps)).status).toBe(200);
      expect((await handleAiProxy(withContent(anthropicImage(601)), deps)).status).toBe(413);
      expect((await handleAiProxy(withContent(anthropicImage(10), anthropicImage(10), anthropicImage(10)), deps)).status).toBe(400);
      expect((await handleAiProxy(withContent({ type: "text", text: "x".repeat(2049 * 1024) }), deps)).status).toBe(413);
    });

    it("finds photos in OpenAI and Gemini requests too", async () => {
      const openai = { ...deps, config: loadConfig({ MANAGED_AI_PROVIDER: "openai" }) };
      const oReq = (...content: unknown[]) => request({ path: "/openai/v1/responses", query: "", body: { model: "gpt-5.5", input: [{ role: "user", content }] } });
      const oImg = (kb: number, type = "image/jpeg") => ({ type: "input_image", image_url: `data:${type};base64,${b64(kb)}` });
      expect((await handleAiProxy(oReq(oImg(10)), openai)).status).toBe(200);
      expect((await handleAiProxy(oReq(oImg(10), oImg(10)), openai)).status).toBe(400);
      expect((await handleAiProxy(oReq(oImg(1501)), openai)).status).toBe(413);
      expect((await handleAiProxy(oReq({ type: "input_image", image_url: "https://example.com/x.jpg" }), openai)).status).toBe(400);
      expect((await handleAiProxy(oReq({ type: "input_file", file_data: "AAAA" }), openai)).status).toBe(400);

      const gemini = { ...deps, config: loadConfig({ MANAGED_AI_PROVIDER: "gemini" }) };
      const gReq = (...parts: unknown[]) =>
        request({ path: "/gemini/v1beta/models/gemini-3.8-flash:generateContent", query: "", body: { contents: [{ role: "user", parts }] } });
      const gImg = (kb: number, mimeType = "image/jpeg") => ({ inlineData: { mimeType, data: b64(kb) } });
      expect((await handleAiProxy(gReq(gImg(10), { text: "hi" }), gemini)).status).toBe(200);
      expect((await handleAiProxy(gReq(gImg(10), gImg(10)), gemini)).status).toBe(400);
      expect((await handleAiProxy(gReq(gImg(1501)), gemini)).status).toBe(413);
      expect((await handleAiProxy(gReq(gImg(10, "application/pdf")), gemini)).status).toBe(400);
      expect((await handleAiProxy(gReq({ fileData: { fileUri: "gs://x/y.jpg", mimeType: "image/jpeg" } }), gemini)).status).toBe(400);
    });
  });

  describe("follow-up questions", () => {
    const GUIDE = "g-0123456789abcdef";
    const followUp = (over: { attempt?: string; guide?: string | null; token?: string; tools?: unknown[] } = {}) =>
      request({
        token: over.token,
        body: {
          model: "claude-sonnet-5-5",
          max_tokens: 2000,
          messages: [],
          ...(over.tools ? { tools: over.tools } : {}),
        },
        headers: {
          origin: ORIGIN,
          authorization: `Bearer ${over.token ?? "token-alice-xxxxxxxxxxxxxxxx"}`,
          "x-cms-task": "followup.answer",
          "x-cms-attempt": over.attempt ?? "primary",
          ...(over.guide === null ? {} : { "x-cms-guide": over.guide ?? GUIDE }),
        },
      });
    const setFeature = async (scope: "off" | "admins" | "canary" | "all", over: Partial<Record<keyof typeof DEFAULT_FOLLOW_UP_LIMITS, number>> = {}) =>
      store.saveSettings({ ...defaultSettings(deps.config), dailyRequestLimit: 0, features: { followUps: scope, backgroundScans: "off" }, ...over });

    it("refuses them unless the feature is on for the person", async () => {
      await setFeature("off");
      const off = await handleAiProxy(followUp(), deps);
      expect(off.status).toBe(403);
      expect(off.headers["x-cms-error"]).toBe("feature_off");
      expect(upstream).not.toHaveBeenCalled();

      await setFeature("admins");
      expect((await handleAiProxy(followUp(), deps)).status).toBe(403);
      expect((await handleAiProxy(followUp({ token: "token-admin-xxxxxxxxxxxxxxxx" }), deps)).status).toBe(200);

      await setFeature("canary");
      expect((await handleAiProxy(followUp(), deps)).status).toBe(403);
      await store.setCanary("alice@example.com", true, "admin@example.com", NOW);
      expect((await handleAiProxy(followUp(), deps)).status).toBe(200);
      expect((await handleAiProxy(followUp({ token: "token-admin-xxxxxxxxxxxxxxxx" }), deps)).status).toBe(200);

      await store.setCanary("alice@example.com", false, "admin@example.com", NOW);
      await setFeature("all");
      expect((await handleAiProxy(followUp(), deps)).status).toBe(200);
      // Scans themselves never depend on it.
      await setFeature("off");
      expect((await handleAiProxy(request(), deps)).status).toBe(200);
    });

    it("needs the guide it is about", async () => {
      await setFeature("all");
      for (const guide of [null, "short", "has spaces in it", "x".repeat(65)]) {
        expect((await handleAiProxy(followUp({ guide }), deps)).status, String(guide)).toBe(400);
      }
    });

    it("limits the questions per guide, counting a question's fallbacks once", async () => {
      await setFeature("all", { followUpsPerGuide: 2 });
      const first = await handleAiProxy(followUp(), deps);
      expect(first.headers["x-cms-followups-left"]).toBe("1");
      expect(first.headers["Access-Control-Expose-Headers"]).toContain("x-cms-followups-left");
      // The same question tried with the fallback model doesn't count.
      expect((await handleAiProxy(followUp({ attempt: "fallback" }), deps)).status).toBe(200);
      expect((await handleAiProxy(followUp(), deps)).headers["x-cms-followups-left"]).toBe("0");
      const refused = await handleAiProxy(followUp(), deps);
      expect(refused.status).toBe(429);
      expect(refused.headers["x-cms-error"]).toBe("followup_limit");
      expect(refused.headers["x-cms-followups-left"]).toBe("0");
      expect(JSON.parse(refused.body).error.message).toMatch(/\(2\).*own API key/);

      // Another guide has its own count; the member record keeps only a hash of the guide's key.
      expect((await handleAiProxy(followUp({ guide: "g-fedcba9876543210" }), deps)).status).toBe(200);
      const alice = await store.getMember("alice@example.com");
      expect(Object.keys(alice!.followUps)).toEqual(expect.arrayContaining([followUpKey(GUIDE), followUpKey("g-fedcba9876543210")]));
      expect(JSON.stringify(alice!.followUps)).not.toContain(GUIDE);

      // Admins have no limit; -1 means none for anyone.
      expect((await handleAiProxy(followUp({ token: "token-admin-xxxxxxxxxxxxxxxx" }), deps)).headers["x-cms-followups-left"]).toBeUndefined();
      await setFeature("all", { followUpsPerGuide: -1 });
      const unlimited = await handleAiProxy(followUp(), deps);
      expect(unlimited.status).toBe(200);
      expect(unlimited.headers["x-cms-followups-left"]).toBeUndefined();
    });

    it("starts a guide's count afresh after the retention period", async () => {
      await setFeature("all", { followUpsPerGuide: 1 });
      expect((await handleAiProxy(followUp(), deps)).status).toBe(200);
      expect((await handleAiProxy(followUp(), deps)).status).toBe(429);
      deps.now = () => new Date(NOW.getTime() + 32 * 86_400_000);
      expect((await handleAiProxy(followUp(), deps)).status).toBe(200);
    });

    it("caps their web searches at the admin's limit", async () => {
      await setFeature("all", { followUpMaxSearches: 2 });
      await handleAiProxy(followUp({ tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 8 }] }), deps);
      expect(JSON.parse(upstream.mock.calls[0]![1].body).tools[0].max_uses).toBe(2);

      await setFeature("all", { followUpMaxSearches: 0 });
      const searching = await handleAiProxy(followUp({ tools: [{ type: "web_search_20260209", name: "web_search" }] }), deps);
      expect(searching.status).toBe(400);
      expect((await handleAiProxy(followUp(), deps)).status).toBe(200);

      const openai: Record<string, unknown> = { tools: [{ type: "web_search" }], max_tool_calls: 8 };
      expect(capFollowUpSearches("openai", openai, 3)).toBeNull();
      expect(openai.max_tool_calls).toBe(3);
      expect(capFollowUpSearches("gemini", { tools: [{ googleSearch: {} }] }, 0)).toMatch(/without web search/);
    });
  });
});
