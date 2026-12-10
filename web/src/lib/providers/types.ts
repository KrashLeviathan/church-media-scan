export type ProviderId = "anthropic" | "openai" | "gemini";

export interface AiImage {
  mediaType: "image/jpeg" | "image/png" | "image/webp";
  base64: string;
}

export interface StructuredRequest {
  system: string;
  userText: string;
  image?: AiImage;
  schemaName: string;
  jsonSchema: Record<string, unknown>;
}

export interface CallOptions {
  apiKey: string;
  model: string;
  signal?: AbortSignal;
  /** Injected in tests; defaults to the global fetch. */
  fetch?: typeof fetch;
}

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  defaultModel: string;
  suggestedModels: string[];
  keyUrl: string;
  keyPlaceholder: string;
  /** Returns the model's JSON output (not yet validated). */
  generate(req: StructuredRequest, opts: CallOptions): Promise<unknown>;
}

/** An error whose message is safe to show to the user (never includes the API key). */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly kind: "auth" | "rate_limit" | "refused" | "truncated" | "bad_output" | "network" | "other" = "other",
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export function statusToError(provider: string, status: number): ProviderError {
  if (status === 401 || status === 403) return new ProviderError(`${provider} rejected the API key. Check it in Settings.`, "auth");
  if (status === 429) return new ProviderError(`${provider} rate limit or quota reached. Try again shortly.`, "rate_limit");
  if (status === 404) return new ProviderError(`${provider} doesn't recognise that model name. Check it in Settings.`, "other");
  return new ProviderError(`${provider} request failed (HTTP ${status}).`, "other");
}

export function parseJsonOutput(provider: string, text: string | undefined | null): unknown {
  if (!text) throw new ProviderError(`${provider} returned an empty response.`, "bad_output");
  try {
    return JSON.parse(text);
  } catch {
    throw new ProviderError(`${provider} returned output that wasn't valid JSON.`, "bad_output");
  }
}
