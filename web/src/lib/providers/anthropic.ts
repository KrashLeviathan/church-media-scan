import Anthropic from "@anthropic-ai/sdk";
import {
  ProviderError,
  cleanSources,
  parseJsonOutput,
  statusToError,
  type CallOptions,
  type Effort,
  type GroundedResult,
  type ResearchRequest,
  type ResearchResult,
  type StructuredRequest,
} from "./types";

/** Models that support the server-side refusal fallback (`fallbacks: "default"`). */
const FALLBACK_MODELS = new Set(["claude-opus-5-5", "claude-sonnet-5-5", "claude-opus-5", "claude-fable-5-2", "claude-fable-5-1"]);

const MAX_RESUMES = 4;

/** Dynamic-filtering web search needs Claude 4.6 or later; older models get the basic tool. */
function webSearchTool(model: string, maxUses = 6) {
  const older = /^claude-(3|haiku-4|(opus|sonnet)-4(-[0-5])?($|-\d{8}))/.test(model);
  return { type: older ? "web_search_20250305" : "web_search_20260318", name: "web_search", max_uses: maxUses } as const;
}

function makeClient(opts: CallOptions) {
  // The key goes straight from this browser to Anthropic; it never touches our servers.
  // `dangerouslyAllowBrowser` is appropriate here because the key belongs to the person using the page.
  return new Anthropic({
    apiKey: opts.apiKey,
    dangerouslyAllowBrowser: true,
    maxRetries: 1,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
  });
}

type Block = Anthropic.Beta.BetaContentBlock;

/**
 * Runs one request, resuming while the server pauses a long web-search loop, and returns
 * every content block produced across the resumes, in order.
 */
async function run(
  opts: CallOptions,
  params: { system: string; content: Anthropic.Beta.BetaContentBlockParam[]; webSearch?: boolean; maxSearches?: number; effort?: Effort; format?: Record<string, unknown> },
): Promise<Block[]> {
  const client = makeClient(opts);
  const withFallback = FALLBACK_MODELS.has(opts.model);
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: params.content }];
  const blocks: Block[] = [];
  try {
    let response: Anthropic.Beta.BetaMessage | undefined;
    let container: string | undefined;
    // With web search the server runs a tool loop and may pause; resume by sending the paused turn back unchanged.
    for (let attempt = 0; attempt <= MAX_RESUMES; attempt++) {
      response = await client.beta.messages.create(
        {
          model: opts.model,
          max_tokens: 16000,
          system: params.system,
          messages,
          output_config: { effort: params.effort ?? "medium", ...(params.format ? { format: params.format as never } : {}) },
          ...(params.webSearch ? { tools: [webSearchTool(opts.model, params.maxSearches)] } : {}),
          ...(container ? { container } : {}),
          ...(withFallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
        },
        { signal: opts.signal },
      );
      blocks.push(...response.content);
      container = response.container?.id ?? container;
      if (response.stop_reason !== "pause_turn") break;
      messages.push({ role: "assistant", content: response.content });
    }
    if (!response || response.stop_reason === "pause_turn") {
      throw new ProviderError("Claude took too long researching this title. Try again.", "truncated");
    }
    if (response.stop_reason === "refusal") {
      throw new ProviderError("Claude declined to answer this request.", "refused");
    }
    if (response.stop_reason === "max_tokens") {
      throw new ProviderError("Claude's answer was cut off. Try again.", "truncated");
    }
    return blocks;
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if (error instanceof Anthropic.APIUserAbortError) throw error;
    if (error instanceof Anthropic.APIConnectionError) throw new ProviderError("Couldn't reach Anthropic. Check your connection.", "network");
    if (error instanceof Anthropic.APIError && typeof error.status === "number") throw statusToError("Anthropic", error.status);
    throw new ProviderError("Unexpected error calling Anthropic.");
  }
}

function userContent(req: StructuredRequest): Anthropic.Beta.BetaContentBlockParam[] {
  return [
    ...(req.image
      ? [{ type: "image" as const, source: { type: "base64" as const, media_type: req.image.mediaType, data: req.image.base64 } }]
      : []),
    { type: "text" as const, text: req.userText },
  ];
}

/** The JSON answer is the text after the last search; earlier text blocks are the model's notes between searches. */
function jsonAnswer(blocks: Block[]): unknown {
  const lastToolIndex = blocks.findLastIndex((b) => b.type !== "text");
  const text = blocks
    .slice(lastToolIndex + 1)
    .flatMap((b) => (b.type === "text" ? [b.text] : []))
    .join("");
  return parseJsonOutput("Claude", text);
}

function searchQueries(blocks: Block[]): string[] {
  return blocks.flatMap((b) =>
    b.type === "server_tool_use" && b.name === "web_search" && typeof (b.input as { query?: unknown })?.query === "string"
      ? [(b.input as { query: string }).query]
      : [],
  );
}

/** Prefer the pages Claude actually cited; fall back to everything the searches returned. */
function searchSources(blocks: Block[]) {
  const cited = blocks.flatMap((b) =>
    b.type === "text" ? (b.citations ?? []).flatMap((c) => ("url" in c ? [{ title: c.title, url: c.url }] : [])) : [],
  );
  const found = blocks.flatMap((b) =>
    b.type === "web_search_tool_result" && Array.isArray(b.content) ? b.content.map((r) => ({ title: r.title, url: r.url })) : [],
  );
  return cleanSources(cited.length ? cited : found);
}

export async function generate(req: StructuredRequest, opts: CallOptions): Promise<unknown> {
  const blocks = await run(opts, {
    system: req.system,
    content: userContent(req),
    webSearch: req.webSearch,
    maxSearches: req.maxSearches,
    effort: req.effort,
    format: { type: "json_schema", schema: req.jsonSchema },
  });
  return jsonAnswer(blocks);
}

export async function generateWithSearch(req: StructuredRequest, opts: CallOptions): Promise<GroundedResult> {
  const blocks = await run(opts, {
    system: req.system,
    content: userContent(req),
    webSearch: true,
    maxSearches: req.maxSearches,
    effort: req.effort,
    format: { type: "json_schema", schema: req.jsonSchema },
  });
  return { value: jsonAnswer(blocks), sources: searchSources(blocks), queries: searchQueries(blocks) };
}

export async function research(req: ResearchRequest, opts: CallOptions): Promise<ResearchResult> {
  const blocks = await run(opts, {
    system: req.system,
    content: [{ type: "text", text: req.userText }],
    webSearch: true,
    maxSearches: req.maxSearches,
    effort: req.effort,
  });
  const notes = blocks.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("").trim();
  if (!notes) throw new ProviderError("Claude returned an empty response.", "bad_output");
  return { notes, sources: searchSources(blocks), queries: searchQueries(blocks) };
}
