import type { ProviderId, ProviderInfo } from "./types";

/**
 * Provider metadata is static; each provider's request code (and the Anthropic SDK)
 * is loaded on demand, so people only download the client for the provider they use.
 */
export const PROVIDERS: Record<ProviderId, ProviderInfo> = {
  anthropic: {
    id: "anthropic",
    label: "Anthropic (Claude)",
    defaultModel: "claude-opus-5-5",
    suggestedModels: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
    keyUrl: "https://platform.claude.com/settings/keys",
    keyPlaceholder: "sk-ant-…",
    generate: async (req, opts) => (await import("./anthropic")).generate(req, opts),
  },
  openai: {
    id: "openai",
    label: "OpenAI (GPT)",
    // Model names change often; people can type any model their key supports in Settings.
    defaultModel: "gpt-5.5",
    suggestedModels: ["gpt-5.5", "gpt-5.5-mini"],
    keyUrl: "https://platform.openai.com/api-keys",
    keyPlaceholder: "sk-…",
    generate: async (req, opts) => (await import("./openai")).generate(req, opts),
  },
  gemini: {
    id: "gemini",
    label: "Google (Gemini)",
    defaultModel: "gemini-flash-latest",
    suggestedModels: ["gemini-flash-latest", "gemini-pro-latest", "gemini-flash-lite-latest"],
    keyUrl: "https://aistudio.google.com/apikey",
    keyPlaceholder: "AIza…",
    generate: async (req, opts) => (await import("./gemini")).generate(req, opts),
  },
};

export * from "./types";
