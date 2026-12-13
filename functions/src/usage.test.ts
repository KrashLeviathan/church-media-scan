import { loadConfig, PROVIDER_IDS } from "./config.js";
import { describe, expect, it } from "vitest";
import { DEFAULT_PRICES, estimateCost, extractUsage, priceFor } from "./usage.js";

describe("extractUsage", () => {
  it("reads Anthropic usage, counting cache reads and writes as input", () => {
    const u = extractUsage("anthropic", {
      usage: { input_tokens: 100, cache_creation_input_tokens: 20, cache_read_input_tokens: 30, output_tokens: 50, server_tool_use: { web_search_requests: 3 } },
    });
    expect(u).toEqual({ inputTokens: 150, cachedInputTokens: 30, outputTokens: 50, searches: 3 });
  });

  it("reads OpenAI usage and counts web search calls", () => {
    const u = extractUsage("openai", {
      usage: { input_tokens: 200, input_tokens_details: { cached_tokens: 40 }, output_tokens: 70 },
      output: [{ type: "web_search_call" }, { type: "web_search_call" }, { type: "message" }],
    });
    expect(u).toEqual({ inputTokens: 200, cachedInputTokens: 40, outputTokens: 70, searches: 2 });
  });

  it("reads Gemini usage, counting thinking as output and each search query", () => {
    const u = extractUsage("gemini", {
      usageMetadata: { promptTokenCount: 300, toolUsePromptTokenCount: 10, cachedContentTokenCount: 0, candidatesTokenCount: 40, thoughtsTokenCount: 60 },
      candidates: [{ groundingMetadata: { webSearchQueries: ["a", "b", "c"] } }],
    });
    expect(u).toEqual({ inputTokens: 310, cachedInputTokens: 0, outputTokens: 100, searches: 3 });
  });

  it("returns null when there is no usage block", () => {
    expect(extractUsage("anthropic", { content: [] })).toBeNull();
    expect(extractUsage("gemini", null)).toBeNull();
  });
});

describe("cost", () => {
  it("prices input, cached input, output and searches", () => {
    const price = DEFAULT_PRICES["claude-opus-5-5"]!;
    // 1M uncached input at $4 + 1M cached at $0.20 + 1M output at $20 + 2 searches at $0.01
    expect(estimateCost({ inputTokens: 2e6, cachedInputTokens: 1e6, outputTokens: 1e6, searches: 2 }, price)).toBeCloseTo(24.22, 6);
  });

  it("is null without a price, and matches dated and preview versions but not other models", () => {
    expect(estimateCost({ inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, searches: 0 }, null)).toBeNull();
    const prices = { "gpt-5.5": { input: 1, output: 2 }, "gpt-5.5-mini": { input: 0.1, output: 0.2 }, "gemini-3.8-flash": { input: 3, output: 4 } };
    expect(priceFor("gpt-5.5-mini-2026-01-01", prices)).toEqual({ input: 0.1, output: 0.2 });
    expect(priceFor("gpt-5.5-2026-03-05", prices)).toEqual({ input: 1, output: 2 });
    expect(priceFor("gpt-5.5", prices)).toEqual({ input: 1, output: 2 });
    expect(priceFor("gemini-3.8-flash-preview-12-2026", prices)).toEqual({ input: 3, output: 4 });
    expect(priceFor("gemini-3.8-flash-001", prices)).toEqual({ input: 3, output: 4 });
    // Other models that only share the first letters aren't priced as each other.
    expect(priceFor("gpt-5.5-nano", prices)).toBeNull();
    expect(priceFor("gemini-3.8-flash-lite", prices)).toBeNull();
    expect(priceFor("gpt-5.55", prices)).toBeNull();
    expect(priceFor("other", prices)).toBeNull();
  });

  it("has a default price for each provider's default models", () => {
    for (const provider of PROVIDER_IDS) {
      const { model, reviewModel } = loadConfig({ MANAGED_AI_PROVIDER: provider });
      expect(priceFor(model, DEFAULT_PRICES), model).not.toBeNull();
      expect(priceFor(reviewModel, DEFAULT_PRICES), reviewModel).not.toBeNull();
    }
    expect(priceFor(loadConfig({ MANAGED_AI_PROVIDER: "gemini" }).decisionModel!, DEFAULT_PRICES)).not.toBeNull();
    for (const [model, p] of Object.entries(DEFAULT_PRICES)) {
      // The Decisions API has no output tokens, so no output price.
      if (model !== "gemini-decision-1") expect(p.output, model).toBeGreaterThan(p.input);
      expect(p.cachedInput ?? p.input, model).toBeLessThanOrEqual(p.input);
    }
  });
});
