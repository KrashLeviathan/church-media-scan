import Anthropic from "@anthropic-ai/sdk";
import { ProviderError, parseJsonOutput, statusToError, type StructuredRequest, type CallOptions } from "./types";

/** Models that support the server-side refusal fallback (`fallbacks: "default"`). */
const FALLBACK_MODELS = new Set(["claude-opus-5-5", "claude-sonnet-5-5", "claude-opus-5", "claude-fable-5-2", "claude-fable-5-1"]);

export async function generate(req: StructuredRequest, opts: CallOptions): Promise<unknown> {
  // The key goes straight from this browser to Anthropic; it never touches our servers.
  // `dangerouslyAllowBrowser` is appropriate here because the key belongs to the person using the page.
  const client = new Anthropic({
    apiKey: opts.apiKey,
    dangerouslyAllowBrowser: true,
    maxRetries: 1,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
  });
  const withFallback = FALLBACK_MODELS.has(opts.model);
  try {
    const response = await client.beta.messages.create(
      {
        model: opts.model,
        max_tokens: 16000,
        system: req.system,
        messages: [
          {
            role: "user",
            content: [
              ...(req.image
                ? [{ type: "image" as const, source: { type: "base64" as const, media_type: req.image.mediaType, data: req.image.base64 } }]
                : []),
              { type: "text" as const, text: req.userText },
            ],
          },
        ],
        output_config: { effort: "medium", format: { type: "json_schema", schema: req.jsonSchema } },
        ...(withFallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      },
      { signal: opts.signal },
    );
    if (response.stop_reason === "refusal") {
      throw new ProviderError("Claude declined to answer this request.", "refused");
    }
    if (response.stop_reason === "max_tokens") {
      throw new ProviderError("Claude's answer was cut off. Try again.", "truncated");
    }
    const text = response.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    return parseJsonOutput("Claude", text);
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if (error instanceof Anthropic.APIUserAbortError) throw error;
    if (error instanceof Anthropic.APIConnectionError) throw new ProviderError("Couldn't reach Anthropic. Check your connection.", "network");
    if (error instanceof Anthropic.APIError && typeof error.status === "number") throw statusToError("Anthropic", error.status);
    throw new ProviderError("Unexpected error calling Anthropic.");
  }
}
