import { ProviderError, parseJsonOutput, statusToError, type StructuredRequest, type CallOptions } from "./types";

interface ResponsesOutput {
  output?: { type?: string; content?: { type?: string; text?: string; refusal?: string }[] }[];
  status?: string;
  incomplete_details?: { reason?: string } | null;
}

export async function generate(req: StructuredRequest, opts: CallOptions): Promise<unknown> {
  const doFetch = opts.fetch ?? fetch;
  const content: unknown[] = [{ type: "input_text", text: req.userText }];
  if (req.image) content.unshift({ type: "input_image", image_url: `data:${req.image.mediaType};base64,${req.image.base64}` });
  let res: Response;
  try {
    res = await doFetch("https://api.openai.com/v1/responses", {
      method: "POST",
      signal: opts.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${opts.apiKey}` },
      body: JSON.stringify({
        model: opts.model,
        instructions: req.system,
        input: [{ role: "user", content }],
        text: { format: { type: "json_schema", name: req.schemaName, schema: req.jsonSchema, strict: true } },
        store: false, // ask OpenAI not to retain the response for later retrieval
      }),
    });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new ProviderError("Couldn't reach OpenAI. Check your connection.", "network");
  }
  if (!res.ok) throw statusToError("OpenAI", res.status);
  const data = (await res.json()) as ResponsesOutput;
  if (data.status === "incomplete") throw new ProviderError("OpenAI's answer was cut off. Try again.", "truncated");
  const parts = (data.output ?? []).filter((o) => o.type === "message").flatMap((o) => o.content ?? []);
  if (parts.some((p) => p.type === "refusal")) throw new ProviderError("OpenAI declined to answer this request.", "refused");
  return parseJsonOutput("OpenAI", parts.filter((p) => p.type === "output_text").map((p) => p.text ?? "").join(""));
}
