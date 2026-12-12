import type { z } from "zod";
import { analysisSystem, analysisUserText, identifyUserText, IDENTIFY_SYSTEM, MAX_RESEARCH_SEARCHES, RESEARCH_SYSTEM, researchUserText } from "./prompts";
import { PROVIDERS, ProviderError, type AiImage, type CallOptions, type ProviderId, type ResearchResult } from "./providers";
import { CONTENT_CATEGORIES, Identification, ReportDraft, toPortableJsonSchema, type Report } from "./schema";
import type { CatalogRecord } from "./lookup";

export interface AiSettings {
  provider: ProviderId;
  /** Model for identifying the cover (cheap and fast is fine). */
  model: string;
  /** Model for researching and writing the guide; judgement matters here. Defaults to `model`. */
  reviewModel?: string;
  apiKey: string;
  /** Overrides fetch for every provider request (used by the included-AI mode). */
  fetch?: typeof fetch;
}

const identificationJson = toPortableJsonSchema(Identification);
const reportJson = toPortableJsonSchema(ReportDraft);

function validate<T>(schema: z.ZodType<T>, value: unknown, provider: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ProviderError(`${provider} returned an answer in an unexpected shape. Try again.`, "bad_output");
  return parsed.data;
}

function callOpts(s: AiSettings, signal?: AbortSignal, f?: typeof fetch): CallOptions {
  return { apiKey: s.apiKey, model: s.model, signal, fetch: f ?? s.fetch };
}

export async function identifyMedia(
  settings: AiSettings,
  input: { image?: AiImage; typedQuery?: string },
  signal?: AbortSignal,
  fetchImpl?: typeof fetch,
): Promise<Identification> {
  const provider = PROVIDERS[settings.provider];
  const raw = await provider.generate(
    {
      system: IDENTIFY_SYSTEM,
      // Reading a cover needs little reasoning; this keeps the first step quick.
      effort: "low",
      userText: identifyUserText(input.typedQuery ?? null),
      image: input.image,
      schemaName: "identification",
      jsonSchema: identificationJson,
    },
    callOpts(settings, signal, fetchImpl),
  );
  return validate(Identification, raw, provider.label);
}

export function summarizeCatalog(records: CatalogRecord[]): string | null {
  if (records.length === 0) return null;
  return records
    .slice(0, 3)
    .map((r) =>
      [
        `- ${r.title}${r.authors.length ? ` by ${r.authors.join(", ")}` : ""}${r.year ? ` (${r.year})` : ""} [${r.source}]`,
        r.maturityRating && `  Publisher maturity flag: ${r.maturityRating}`,
        r.subjects.length > 0 && `  Subjects: ${r.subjects.join(", ")}`,
        r.description && `  Description: ${r.description}`,
      ]
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n");
}

export const NO_SEARCH_CAVEAT =
  "Web search wasn't available with this API key (the provider refused it with a quota error), so this guide is based on the AI's own knowledge only and may miss details. Preview the work yourself before deciding.";

export const NOT_SEARCHED_CAVEAT =
  "The AI didn't find any web sources for this title, so this guide is based on its own knowledge only and may miss details. Preview the work yourself before deciding.";

/** Categories where a wrong "none" would mislead a parent most; these need a source to be rated "none". */
const NEEDS_EVIDENCE = new Set<string>(CONTENT_CATEGORIES.filter((c) => c !== "Attitudes & behavior" && c !== "Consumerism"));

function unsupported(evidence: string): boolean {
  return !evidence.trim() || /own knowledge|none found|^n\/?a$/i.test(evidence.trim());
}

/**
 * The rules the app enforces on the AI's draft, whatever the model says:
 * - "none" in a sensitive category needs a named source from real research, else it becomes "unknown";
 * - confidence is "low" without research, and at most "medium" while a sensitive category is unverified;
 * - the guide lists the web pages the research step actually read.
 */
export function applyEvidenceRules(
  draft: ReportDraft,
  research: Pick<ResearchResult, "sources"> | null,
  noResearchCaveat = NOT_SEARCHED_CAVEAT,
): Report {
  const contentAreas = draft.contentAreas.map((area) => {
    if (!NEEDS_EVIDENCE.has(area.category) || area.level !== "none") return area;
    if (research && !unsupported(area.evidence)) return area;
    return {
      ...area,
      level: "unknown" as const,
      details: `No source the AI found confirmed that this is absent, so treat it as unchecked. The AI's own impression: ${area.details}`,
    };
  });
  const unverified = contentAreas
    .filter((a) => NEEDS_EVIDENCE.has(a.category) && (a.level === "unknown" || unsupported(a.evidence)))
    .map((a) => a.category);

  let confidence = draft.confidence;
  const caveats = [draft.caveats];
  if (!research) {
    confidence = "low";
    caveats.unshift(noResearchCaveat);
  } else if (unverified.length > 0) {
    if (confidence === "high") confidence = "medium";
    caveats.push(`Not confirmed by any source: ${unverified.join(", ")}.`);
  }
  return {
    ...draft,
    contentAreas,
    confidence,
    caveats: caveats.filter(Boolean).join(" "),
    sources: research?.sources ?? [],
  };
}

export async function analyzeMedia(
  settings: AiSettings,
  identification: Identification,
  catalog: CatalogRecord[],
  reviewPrompt: string,
  signal?: AbortSignal,
  fetchImpl?: typeof fetch,
): Promise<Report> {
  const provider = PROVIDERS[settings.provider];
  const opts = { ...callOpts(settings, signal, fetchImpl), model: settings.reviewModel?.trim() || settings.model };
  const catalogSummary = summarizeCatalog(catalog);

  // Step 1: targeted web research, as its own request so the model has to search before it judges.
  let research: ResearchResult | null = null;
  let noResearchCaveat = NOT_SEARCHED_CAVEAT;
  try {
    research = await provider.research(
      {
        system: RESEARCH_SYSTEM,
        userText: researchUserText(identification, catalogSummary),
        // Choosing searches and judging sources is where accuracy is won, so this step keeps medium effort.
        effort: "medium",
        maxSearches: MAX_RESEARCH_SEARCHES,
      },
      opts,
    );
    // Notes written without a single search are only the model's memory; don't present them as research.
    if (research.queries.length === 0 && research.sources.length === 0) research = null;
  } catch (error) {
    // Some keys (e.g. a Gemini project without search quota) refuse only the search tool, with a 429.
    // Carry on without research rather than leave the parent with nothing, and say so in the guide.
    if (!(error instanceof ProviderError) || error.kind !== "rate_limit") throw error;
    noResearchCaveat = NO_SEARCH_CAVEAT;
  }

  // Step 2: write the guide from the notes.
  const raw = await provider.generate(
    {
      system: analysisSystem(reviewPrompt, research !== null),
      // The facts are already in the notes; writing them up doesn't need long deliberation.
      // Without research the model works from memory, so let it think harder.
      effort: research ? "low" : "medium",
      userText: analysisUserText(identification, catalogSummary, research?.notes ?? null),
      schemaName: "parent_media_guide",
      jsonSchema: reportJson,
    },
    opts,
  );
  return applyEvidenceRules(validate(ReportDraft, raw, provider.label), research, noResearchCaveat);
}
