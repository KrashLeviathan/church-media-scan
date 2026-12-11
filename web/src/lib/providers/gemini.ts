import {
  ProviderError,
  cleanSources,
  fetchWithRetry,
  parseJsonOutput,
  readErrorDetail,
  statusToError,
  type CallOptions,
  type ResearchRequest,
  type ResearchResult,
  type StructuredRequest,
} from "./types";

interface GenerateContentResponse {
  candidates?: {
    content?: { parts?: { text?: string; thought?: boolean }[] };
    finishReason?: string;
    groundingMetadata?: {
      webSearchQueries?: string[];
      groundingChunks?: { web?: { uri?: string; title?: string } }[];
    };
  }[];
  promptFeedback?: { blockReason?: string };
}

async function call(opts: CallOptions, body: Record<string, unknown>) {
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
  if (!res.ok) throw statusToError("Gemini", res.status, res.status === 429 || res.status === 402 ? await readErrorDetail(res, opts.apiKey) : null);
  const data = (await res.json()) as GenerateContentResponse;
  if (data.promptFeedback?.blockReason) throw new ProviderError("Gemini declined to answer this request.", "refused");
  const candidate = data.candidates?.[0];
  if (candidate?.finishReason === "MAX_TOKENS") throw new ProviderError("Gemini's answer was cut off. Try again.", "truncated");
  if (candidate?.finishReason === "SAFETY") throw new ProviderError("Gemini declined to answer this request.", "refused");
  const text = (candidate?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join("");
  return { text, grounding: candidate?.groundingMetadata };
}

export async function generate(req: StructuredRequest, opts: CallOptions): Promise<unknown> {
  const parts: unknown[] = [{ text: req.userText }];
  if (req.image) parts.unshift({ inlineData: { mimeType: req.image.mediaType, data: req.image.base64 } });
  const { text } = await call(opts, {
    systemInstruction: { parts: [{ text: req.system }] },
    contents: [{ role: "user", parts }],
    generationConfig: { responseMimeType: "application/json", responseJsonSchema: req.jsonSchema },
    ...(req.webSearch ? { tools: [{ googleSearch: {} }] } : {}),
  });
  return parseJsonOutput("Gemini", text);
}

export async function research(req: ResearchRequest, opts: CallOptions): Promise<ResearchResult> {
  const { text, grounding } = await call(opts, {
    systemInstruction: { parts: [{ text: req.system }] },
    contents: [{ role: "user", parts: [{ text: req.userText }] }],
    tools: [{ googleSearch: {} }],
  });
  if (!text.trim()) throw new ProviderError("Gemini returned an empty response.", "bad_output");
  return {
    notes: text,
    // Gemini links go through a Google redirect; the title is the site's domain.
    sources: cleanSources((grounding?.groundingChunks ?? []).map((c) => ({ title: c.web?.title, url: c.web?.uri }))),
    queries: (grounding?.webSearchQueries ?? []).filter((q) => typeof q === "string"),
  };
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
