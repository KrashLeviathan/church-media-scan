import type { ProviderId, ProviderInfo } from "./types";

/**
 * Provider metadata is static; each provider's request code (and the Anthropic SDK)
 * is loaded on demand, so people only download the client for the provider they use.
 */
export const PROVIDERS: Record<ProviderId, ProviderInfo> = {
  anthropic: {
    id: "anthropic",
    label: "Anthropic (Claude)",
    defaultModel: "claude-haiku-5-5",
    defaultReviewModel: "claude-opus-5-5",
    suggestedModels: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
    keyUrl: "https://platform.claude.com/settings/keys",
    keyPlaceholder: "sk-ant-…",
    generate: async (req, opts) => (await import("./anthropic")).generate(req, opts),
    generateWithSearch: async (req, opts) => (await import("./anthropic")).generateWithSearch(req, opts),
    research: async (req, opts) => (await import("./anthropic")).research(req, opts),
  },
  openai: {
    id: "openai",
    label: "OpenAI (GPT)",
    // Model names change often; people can type any model their key supports in Settings.
    defaultModel: "gpt-5.4-mini",
    defaultReviewModel: "gpt-5.5",
    suggestedModels: ["gpt-5.5", "gpt-5.4-mini"],
    keyUrl: "https://platform.openai.com/api-keys",
    keyPlaceholder: "sk-…",
    generate: async (req, opts) => (await import("./openai")).generate(req, opts),
    generateWithSearch: async (req, opts) => (await import("./openai")).generateWithSearch(req, opts),
    research: async (req, opts) => (await import("./openai")).research(req, opts),
  },
  gemini: {
    id: "gemini",
    label: "Google (Gemini)",
    defaultModel: "gemini-3.5-flash-lite",
    // Flash-lite is fine for reading a cover but too weak for the review itself.
    defaultReviewModel: "gemini-3.8-flash",
    // Cheap and stable, with image input, Google Search grounding and structured output.
    suggestedModels: ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.8-flash", "gemini-4-hydrogen"],
    listModels: async (opts) => (await import("./gemini")).listModels(opts),
    // Fast mode: answers yes/no and scale questions with probabilities, billed for input only.
    decisionModel: "gemini-decision-1",
    decide: async (req, opts) => (await import("./gemini")).decide(req, opts),
    keyUrl: "https://aistudio.google.com/apikey",
    keyPlaceholder: "AIza…",
    generate: async (req, opts) => (await import("./gemini")).generate(req, opts),
    generateWithSearch: async (req, opts) => (await import("./gemini")).generateWithSearch(req, opts),
    research: async (req, opts) => (await import("./gemini")).research(req, opts),
  },
};

export * from "./types";
