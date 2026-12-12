import {
  ProviderError,
  cleanSources,
  fetchWithRetry,
  parseJsonOutput,
  readErrorDetail,
  statusToError,
  type CallOptions,
  type Effort,
  type ResearchRequest,
  type ResearchResult,
  type StructuredRequest,
} from "./types";

interface ResponsesOutput {
  output?: {
    type?: string;
    action?: { query?: string; queries?: string[] };
    content?: { type?: string; text?: string; refusal?: string; annotations?: { type?: string; url?: string; title?: string }[] }[];
  }[];
  status?: string;
  incomplete_details?: { reason?: string } | null;
}

/** Only reasoning models (GPT-5 family, o-series) accept `reasoning`; others reject the request. */
function reasoning(model: string, effort: Effort | undefined) {
  return effort && /^(gpt-[5-9]|o\d)/.test(model) ? { reasoning: { effort } } : {};
}

async function call(opts: CallOptions, body: Record<string, unknown>) {
  const doFetch = opts.fetch ?? fetch;
  let res: Response;
  try {
    res = await fetchWithRetry(doFetch, "https://api.openai.com/v1/responses", {
      method: "POST",
      signal: opts.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${opts.apiKey}` },
      body: JSON.stringify({
        model: opts.model,
        ...body,
        store: false, // ask OpenAI not to retain the response for later retrieval
      }),
    });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new ProviderError("Couldn't reach OpenAI. Check your connection.", "network");
  }
  if (!res.ok) throw statusToError("OpenAI", res.status, res.status === 429 || res.status === 402 ? await readErrorDetail(res, opts.apiKey) : null);
  const data = (await res.json()) as ResponsesOutput;
  if (data.status === "incomplete") throw new ProviderError("OpenAI's answer was cut off. Try again.", "truncated");
  const parts = (data.output ?? []).filter((o) => o.type === "message").flatMap((o) => o.content ?? []);
  if (parts.some((p) => p.type === "refusal")) throw new ProviderError("OpenAI declined to answer this request.", "refused");
  const text = parts.filter((p) => p.type === "output_text");
  return { data, text };
}

export async function generate(req: StructuredRequest, opts: CallOptions): Promise<unknown> {
  const content: unknown[] = [{ type: "input_text", text: req.userText }];
  if (req.image) content.unshift({ type: "input_image", image_url: `data:${req.image.mediaType};base64,${req.image.base64}` });
  const { text } = await call(opts, {
    instructions: req.system,
    input: [{ role: "user", content }],
    ...(req.webSearch ? { tools: [{ type: "web_search" }] } : {}),
    ...reasoning(opts.model, req.effort),
    text: { format: { type: "json_schema", name: req.schemaName, schema: req.jsonSchema, strict: true } },
  });
  return parseJsonOutput("OpenAI", text.map((p) => p.text ?? "").join(""));
}

export async function research(req: ResearchRequest, opts: CallOptions): Promise<ResearchResult> {
  const { data, text } = await call(opts, {
    instructions: req.system,
    input: [{ role: "user", content: [{ type: "input_text", text: req.userText }] }],
    tools: [{ type: "web_search" }],
    ...(req.maxSearches ? { max_tool_calls: req.maxSearches } : {}),
    ...reasoning(opts.model, req.effort),
  });
  const notes = text.map((p) => p.text ?? "").join("");
  if (!notes.trim()) throw new ProviderError("OpenAI returned an empty response.", "bad_output");
  const queries = (data.output ?? [])
    .filter((o) => o.type === "web_search_call")
    .flatMap((o) => o.action?.queries ?? (o.action?.query ? [o.action.query] : []));
  const cited = text.flatMap((p) => p.annotations ?? []).filter((a) => a.type === "url_citation");
  return { notes, sources: cleanSources(cited), queries };
}
