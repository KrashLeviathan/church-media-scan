import {
  ProviderError,
  cleanSources,
  fetchWithRetry,
  parseJsonOutput,
  readErrorDetail,
  statusToError,
  type CallOptions,
  type DecisionRequest,
  type Effort,
  type GroundedResult,
  type ResearchRequest,
  type ResearchResult,
  type StructuredRequest,
} from "./types";

interface GroundingMetadata {
  webSearchQueries?: string[];
  groundingChunks?: { web?: { uri?: string; title?: string } }[];
}

interface GenerateContentResponse {
  candidates?: {
    content?: { parts?: { text?: string; thought?: boolean }[] };
    finishReason?: string;
    groundingMetadata?: GroundingMetadata;
  }[];
  promptFeedback?: { blockReason?: string };
}

/**
 * Gemini 3 and later think dynamically (often for a long time) unless told otherwise. Gemini 1
 * and 2 use a different setting, so leave them alone; any other model that rejects the level
 * is asked again without it (see call()).
 */
function thinking(model: string, effort: Effort | undefined) {
  return effort && !/^gemini-[12]\./.test(model) ? { thinkingConfig: { thinkingLevel: effort } } : {};
}

/** The request without the thinking setting, or null if it had none. */
function withoutThinking(body: Record<string, unknown>): Record<string, unknown> | null {
  const config = body.generationConfig as Record<string, unknown> | undefined;
  if (!config || !("thinkingConfig" in config)) return null;
  const { thinkingConfig: _, ...rest } = config;
  return { ...body, generationConfig: rest };
}

async function call(opts: CallOptions, body: Record<string, unknown>): Promise<{ text: string; grounding: GroundingMetadata | undefined }> {
  const doFetch = opts.fetch ?? fetch;
  if (!/^[\w.-]+$/.test(opts.model)) throw new ProviderError("Invalid Gemini model name.");
  let res: Response;
  try {
    res = await fetchWithRetry(doFetch, `https://generativelanguage.googleapis.com/v1beta/models/${opts.model}:generateContent`, {
      method: "POST",
      signal: opts.signal,
      // Send the key in a header rather than the URL so it can't end up in logs or history.
      headers: { "Content-Type": "application/json", "x-goog-api-key": opts.apiKey },
      body: JSON.stringify(body),
    });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new ProviderError("Couldn't reach Google. Check your connection.", "network");
  }
  // A model that doesn't take a thinking level answers 400; ask again with its default thinking.
  const fallback = res.status === 400 ? withoutThinking(body) : null;
  if (fallback) {
    await res.body?.cancel().catch(() => {});
    return call(opts, fallback);
  }
  if (!res.ok) throw statusToError("Gemini", res.status, res.status === 429 || res.status === 402 ? await readErrorDetail(res, opts.apiKey) : null);
  const data = (await res.json()) as GenerateContentResponse;
  if (data.promptFeedback?.blockReason) throw new ProviderError("Gemini declined to answer this request.", "refused");
  const candidate = data.candidates?.[0];
  if (candidate?.finishReason === "MAX_TOKENS") throw new ProviderError("Gemini's answer was cut off. Try again.", "truncated");
  if (candidate?.finishReason === "SAFETY") throw new ProviderError("Gemini declined to answer this request.", "refused");
  const text = (candidate?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join("");
  return { text, grounding: candidate?.groundingMetadata };
}

function structuredBody(req: StructuredRequest, model: string): Record<string, unknown> {
  const parts: unknown[] = [{ text: req.userText }];
  if (req.image) parts.unshift({ inlineData: { mimeType: req.image.mediaType, data: req.image.base64 } });
  return {
    systemInstruction: { parts: [{ text: req.system }] },
    contents: [{ role: "user", parts }],
    generationConfig: { responseMimeType: "application/json", responseJsonSchema: req.jsonSchema, ...thinking(model, req.effort) },
    ...(req.webSearch ? { tools: [{ googleSearch: {} }] } : {}),
  };
}

/** Gemini links go through a Google redirect; the title is the site's domain. */
function grounded(grounding: GroundingMetadata | undefined) {
  return {
    sources: cleanSources((grounding?.groundingChunks ?? []).map((c) => ({ title: c.web?.title, url: c.web?.uri }))),
    queries: (grounding?.webSearchQueries ?? []).filter((q) => typeof q === "string"),
  };
}

export async function generate(req: StructuredRequest, opts: CallOptions): Promise<unknown> {
  const { text } = await call(opts, structuredBody(req, opts.model));
  return parseJsonOutput("Gemini", text);
}

/** Google Search grounding with structured output (Gemini 3 and later). Gemini has no search limit to set. */
export async function generateWithSearch(req: StructuredRequest, opts: CallOptions): Promise<GroundedResult> {
  const { text, grounding } = await call(opts, structuredBody({ ...req, webSearch: true }, opts.model));
  return { value: parseJsonOutput("Gemini", text), ...grounded(grounding) };
}

export async function research(req: ResearchRequest, opts: CallOptions): Promise<ResearchResult> {
  const { text, grounding } = await call(opts, {
    systemInstruction: { parts: [{ text: req.system }] },
    contents: [{ role: "user", parts: [{ text: req.userText }] }],
    tools: [{ googleSearch: {} }],
    ...(req.effort ? { generationConfig: thinking(opts.model, req.effort) } : {}),
  });
  if (!text.trim()) throw new ProviderError("Gemini returned an empty response.", "bad_output");
  return { notes: text, ...grounded(grounding) };
}

/**
 * The Decisions API (https://aistudio.google.com/docs/decisions-api): the questions share one text
 * input, and each answer is a probability (yes/no), a choice with probabilities, or a score on a
 * scale. It has no output tokens and no web search. Returns the `answers` object as sent.
 */
export async function decide(req: DecisionRequest, opts: CallOptions): Promise<unknown> {
  const doFetch = opts.fetch ?? fetch;
  if (!/^[\w.-]+$/.test(opts.model)) throw new ProviderError("Invalid Gemini model name.");
  let res: Response;
  try {
    res = await fetchWithRetry(doFetch, "https://generativelanguage.googleapis.com/v1beta/decisions", {
      method: "POST",
      signal: opts.signal,
      headers: { "Content-Type": "application/json", "x-goog-api-key": opts.apiKey },
      body: JSON.stringify({ model: opts.model, input: [{ type: "text", text: req.input }], questions: req.questions }),
    });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new ProviderError("Couldn't reach Google. Check your connection.", "network");
  }
  if (!res.ok) throw statusToError("Gemini", res.status, res.status === 429 || res.status === 402 ? await readErrorDetail(res, opts.apiKey) : null);
  const data = (await res.json().catch(() => null)) as { answers?: unknown } | null;
  if (!data?.answers) throw new ProviderError("Gemini returned an empty response.", "bad_output");
  return data.answers;
}

interface ListModelsResponse {
  models?: { name?: string; supportedGenerationMethods?: string[] }[];
  nextPageToken?: string;
}

/** Gemini model codes this key can call with generateContent, minus image/audio/TTS/embedding-only models. */
export async function listModels(opts: CallOptions): Promise<string[]> {
  const doFetch = opts.fetch ?? fetch;
  const codes: string[] = [];
  let pageToken = "";
  for (let page = 0; page < 5; page++) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;
    const res = await doFetch(url, { signal: opts.signal, headers: { "x-goog-api-key": opts.apiKey } });
    if (!res.ok) throw statusToError("Gemini", res.status);
    const data = (await res.json()) as ListModelsResponse;
    for (const m of data.models ?? []) {
      const code = m.name?.replace(/^models\//, "") ?? "";
      if (!/^gemini-[\w.-]+$/.test(code) || !m.supportedGenerationMethods?.includes("generateContent")) continue;
      if (/(image|tts|audio|live|embedding|robotics|transcribe)/.test(code)) continue;
      codes.push(code);
    }
    pageToken = data.nextPageToken ?? "";
    if (!pageToken) break;
  }
  return [...new Set(codes)].sort();
}
