import { ProviderError, parseJsonOutput, statusToError, type StructuredRequest, type CallOptions } from "./types";

interface GenerateContentResponse {
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
}

export async function generate(req: StructuredRequest, opts: CallOptions): Promise<unknown> {
  const doFetch = opts.fetch ?? fetch;
  if (!/^[\w.-]+$/.test(opts.model)) throw new ProviderError("Invalid Gemini model name.");
  const parts: unknown[] = [{ text: req.userText }];
  if (req.image) parts.unshift({ inlineData: { mimeType: req.image.mediaType, data: req.image.base64 } });
  let res: Response;
  try {
    res = await doFetch(`https://generativelanguage.googleapis.com/v1beta/models/${opts.model}:generateContent`, {
      method: "POST",
      signal: opts.signal,
      // Send the key in a header rather than the URL so it can't end up in logs or history.
      headers: { "Content-Type": "application/json", "x-goog-api-key": opts.apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: req.system }] },
        contents: [{ role: "user", parts }],
        generationConfig: { responseMimeType: "application/json", responseJsonSchema: req.jsonSchema },
      }),
    });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new ProviderError("Couldn't reach Google. Check your connection.", "network");
  }
  if (!res.ok) throw statusToError("Gemini", res.status);
  const data = (await res.json()) as GenerateContentResponse;
  if (data.promptFeedback?.blockReason) throw new ProviderError("Gemini declined to answer this request.", "refused");
  const candidate = data.candidates?.[0];
  if (candidate?.finishReason === "MAX_TOKENS") throw new ProviderError("Gemini's answer was cut off. Try again.", "truncated");
  if (candidate?.finishReason === "SAFETY") throw new ProviderError("Gemini declined to answer this request.", "refused");
  return parseJsonOutput("Gemini", (candidate?.content?.parts ?? []).map((p) => p.text ?? "").join(""));
}
