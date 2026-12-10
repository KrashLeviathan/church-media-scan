import type { z } from "zod";
import { analysisSystem, analysisUserText, identifyUserText, IDENTIFY_SYSTEM, type FamilyContext } from "./prompts";
import { PROVIDERS, ProviderError, type AiImage, type CallOptions, type ProviderId } from "./providers";
import { Identification, Report, toPortableJsonSchema } from "./schema";
import type { CatalogRecord } from "./lookup";

export interface AiSettings {
  provider: ProviderId;
  model: string;
  apiKey: string;
}

const identificationJson = toPortableJsonSchema(Identification);
const reportJson = toPortableJsonSchema(Report);

function validate<T>(schema: z.ZodType<T>, value: unknown, provider: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ProviderError(`${provider} returned an answer in an unexpected shape. Try again.`, "bad_output");
  return parsed.data;
}

function callOpts(s: AiSettings, signal?: AbortSignal, f?: typeof fetch): CallOptions {
  return { apiKey: s.apiKey, model: s.model, signal, fetch: f };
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

export async function analyzeMedia(
  settings: AiSettings,
  identification: Identification,
  catalog: CatalogRecord[],
  family: FamilyContext,
  signal?: AbortSignal,
  fetchImpl?: typeof fetch,
): Promise<Report> {
  const provider = PROVIDERS[settings.provider];
  const raw = await provider.generate(
    {
      system: analysisSystem(family),
      userText: analysisUserText(identification, summarizeCatalog(catalog)),
      schemaName: "parent_media_guide",
      jsonSchema: reportJson,
    },
    callOpts(settings, signal, fetchImpl),
  );
  return validate(Report, raw, provider.label);
}
