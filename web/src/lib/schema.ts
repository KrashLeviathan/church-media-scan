import { z } from "zod";

export const MEDIA_TYPES = ["book", "movie", "tv", "game", "music", "other"] as const;
export const MediaType = z.enum(MEDIA_TYPES);
export type MediaType = z.infer<typeof MediaType>;

export const Confidence = z.enum(["high", "medium", "low"]);

/** Step 1: what is in the photo (or typed query)? */
export const Identification = z.object({
  found: z.boolean().describe("false if no identifiable media is visible"),
  title: z.string().describe("Full title, or empty string if unknown"),
  creator: z.string().describe("Author, studio, developer or artist; empty string if unknown"),
  mediaType: MediaType,
  year: z.string().describe("Release/publication year if known, else empty string"),
  isbn: z.string().describe("ISBN digits if clearly visible, else empty string"),
  confidence: Confidence,
  notes: z.string().describe("One short sentence on how it was identified or what is ambiguous"),
});
export type Identification = z.infer<typeof Identification>;

export const CONTENT_CATEGORIES = [
  "Violence & scariness",
  "Language",
  "Sex, romance & nudity",
  "Sexuality & gender identity",
  "Drugs, alcohol & smoking",
  "Spiritual & occult content",
  "Attitudes & behavior",
  "Consumerism",
] as const;
export type ContentCategory = (typeof CONTENT_CATEGORIES)[number];

/**
 * How a category is shown to parents, where that differs from its stored name. The stored names
 * stay as they are so saved guides, shared links and the benchmark's ground truth keep working.
 */
const CATEGORY_LABELS: Partial<Record<ContentCategory, string>> = {
  "Spiritual & occult content": "Magic & spiritual themes",
};

export function categoryLabel(category: ContentCategory): string {
  return CATEGORY_LABELS[category] ?? category;
}

/** A level of content, from none to significant; "unknown" when it couldn't be verified. */
export const CONTENT_LEVELS = ["none", "mild", "moderate", "significant", "unknown"] as const;

const Point = z.object({
  theme: z.string().describe("Short label, e.g. 'Self-sacrifice' or 'Mocking faith'"),
  explanation: z.string().describe("1-3 sentences tied to specifics in the work"),
  scripture: z.string().describe("A relevant Bible reference such as 'Philippians 4:8', or empty string"),
});

/** Step 2: the parent-facing guide as the AI writes it. Everything here may be shared, so it must not contain personal data. */
export const ReportDraft = z.object({
  media: z.object({
    title: z.string(),
    creator: z.string(),
    mediaType: MediaType,
    year: z.string(),
    summary: z.string().describe("2-4 sentence spoiler-light synopsis"),
  }),
  audience: z.object({
    officialRating: z.string().describe("MPAA/ESRB/TV rating or publisher age range if known, else empty string"),
    suggestedMinimumAge: z.number().int().describe("Suggested minimum age in years"),
    ageNote: z.string().describe("Why that age; what maturity is needed"),
  }),
  contentAreas: z
    .array(
      z.object({
        category: z.enum(CONTENT_CATEGORIES),
        level: z
          .enum(CONTENT_LEVELS)
          .describe("Use 'none' only when you know the work and are confident nothing is present; use 'unknown' when you cannot verify"),
        details: z.string().describe("Concrete, non-graphic description of what is present, naming characters where relevant"),
        evidence: z
          .string()
          .default("")
          .describe(
            "The source(s) in the research notes that support this rating, by name (e.g. 'Plugged In; IMDb Parents Guide'). 'own knowledge' if no source covered it. Empty string if nothing supports it.",
          ),
      }),
    )
    .describe("One entry per category, in the listed order"),
  worldview: z.object({
    overview: z.string().describe("How the work's big story and values compare with a Christian worldview"),
    positives: z.array(Point).describe("Things that align with a Christian worldview (truth, goodness, beauty, virtue)"),
    concerns: z
      .array(Point)
      .describe("Things in this work that genuinely conflict with a Christian worldview or need a parent's guidance; empty when there are none"),
  }),
  discussionQuestions: z.array(z.string()).describe("3-5 questions a parent could ask their child"),
  bottomLine: z.string().describe("2-3 sentence takeaway for a busy parent; say so plainly when nothing in the work is a concern"),
  confidence: Confidence.describe(
    "high = specific sources in the research notes cover every content category for this exact work (every season, for TV); medium = sources cover the main storyline but some categories rest on your own knowledge or are unverified; low = little or no research found, or you know little beyond the title and premise",
  ),
  caveats: z
    .string()
    .describe("What you are unsure about or could not verify, which kinds of sources you relied on, and for TV which seasons you covered; empty string if none"),
});
export type ReportDraft = z.infer<typeof ReportDraft>;

export const Source = z.object({ title: z.string().max(120), url: z.string().url().max(2000) });
export type Source = z.infer<typeof Source>;

/** The finished guide: the AI's draft plus the web pages the research step read (added by the app, not the AI). */
export const Report = ReportDraft.extend({
  sources: z
    .array(Source.refine((s) => s.url.startsWith("https://"), "https only"))
    .max(12)
    .default([]),
});
export type Report = z.infer<typeof Report>;

/**
 * Fast mode: a quick check in one AI call (identify the cover and answer a few questions), shown as
 * a dashboard. Less thorough than a full guide, and labelled so. Its yes/no questions and its
 * how-much questions are fixed, so the dashboard always has the same tiles.
 */
export const QUICK_QUESTIONS = {
  lgbtq: "Same-sex relationships or gender identity themes",
  nudity: "Nudity",
  selfHarm: "Suicide or self-harm",
  mocksFaith: "Mocks God or faith",
} as const;
export type QuickQuestionId = keyof typeof QUICK_QUESTIONS;

export const QUICK_LEVELS = {
  violence: "Violence & gore",
  sex: "Sex & romance",
  language: "Bad language",
  substances: "Drugs & alcohol",
  occult: "Magic & spiritual themes",
} as const;
export type QuickLevelId = keyof typeof QUICK_LEVELS;

const QUICK_NOTE = z.string().describe("One short, non-graphic sentence on what is there (naming characters where relevant); empty string if nothing");
const QUICK_SOURCE = z
  .string()
  .describe("The site(s) from your search that support this answer, by name (e.g. 'IMDb Parents Guide'); 'own knowledge' if none did; empty string if nothing supports it");

const YesNo = z.object({
  answer: z.enum(["yes", "no", "unsure"]).describe("'no' only when a source that covers this work in detail supports it; 'unsure' when you can't verify"),
  note: QUICK_NOTE,
  source: QUICK_SOURCE,
});
export type QuickAnswer = z.infer<typeof YesNo>;

const Degree = z.object({
  level: z.enum(CONTENT_LEVELS).describe("'none' only when a source that covers this work in detail supports it; 'unknown' when you can't verify"),
  note: QUICK_NOTE,
  source: QUICK_SOURCE,
});
export type QuickDegree = z.infer<typeof Degree>;

const mapValues = <K extends string, V>(keys: Record<K, unknown>, value: V) =>
  Object.fromEntries(Object.keys(keys).map((k) => [k, value])) as Record<K, V>;

/** What the AI returns in fast mode. */
export const QuickDraft = z.object({
  found: z.boolean().describe("false if no identifiable media is in the photo or text"),
  media: z.object({
    title: z.string().describe("Full title, or empty string if unknown"),
    creator: z.string().describe("Author, studio, developer or artist; empty string if unknown"),
    mediaType: MediaType,
    year: z.string().describe("Release/publication year if known, else empty string"),
  }),
  officialRating: z.string().describe("MPAA/ESRB/TV rating or publisher age range if known, else empty string"),
  suggestedMinimumAge: z.number().int().describe("Suggested minimum age in years"),
  questions: z.object(mapValues(QUICK_QUESTIONS, YesNo)),
  levels: z.object(mapValues(QUICK_LEVELS, Degree)),
  faith: z.string().describe("One sentence on how the work's message lines up with a Christian worldview"),
  bottomLine: z.string().describe("1-2 sentence takeaway for a busy parent"),
  confidence: Confidence.describe("high = sources cover this exact work in detail; medium = some answers rest on your own knowledge; low = little or nothing found"),
  caveats: z.string().describe("What you couldn't verify; empty string if none"),
});
export type QuickDraft = z.infer<typeof QuickDraft>;

/** The finished quick check: the draft (minus `found`) plus the pages the AI read, marked as a quick check. */
export const QuickReport = QuickDraft.omit({ found: true }).extend({
  kind: z.literal("quick"),
  /** How it was answered: a model that searched the web, or Gemini's Decisions API (no search, likelihoods only). */
  method: z.enum(["search", "decisions"]).optional(),
  sources: Report.shape.sources,
});
export type QuickReport = z.infer<typeof QuickReport>;

/** A follow-up question's answer, as the AI writes it (see askFollowUp in scan.ts). Never saved or shared. */
export const FollowUpDraft = z.object({
  onTopic: z
    .boolean()
    .describe("false when the question isn't about this work, a parent's decisions about it, or how it relates to the Christian faith"),
  answer: z
    .string()
    .describe("The answer in plain text, at most about 150 words: no markdown, headings or links. When onTopic is false, a short, friendly note saying what you can help with"),
});
export type FollowUpDraft = z.infer<typeof FollowUpDraft>;

/** Anything that can be shown, saved and shared: a full guide or a quick check. */
export const AnyReport = z.union([QuickReport, Report]);
export type AnyReport = z.infer<typeof AnyReport>;

export function isQuick(report: AnyReport): report is QuickReport {
  return "kind" in report && report.kind === "quick";
}

type JsonSchema = Record<string, unknown>;
const KEEP = new Set(["type", "properties", "required", "items", "enum", "description", "additionalProperties"]);

/**
 * Convert a zod schema into the portable JSON-schema subset that OpenAI strict
 * mode, Anthropic structured outputs and Gemini `responseJsonSchema` all accept:
 * every object is closed and lists every property as required, and validation
 * keywords those APIs reject (min/max, formats, $schema) are dropped. Length and
 * range rules are enforced afterwards by zod instead.
 */
export function toPortableJsonSchema(schema: z.ZodType): JsonSchema {
  const raw = z.toJSONSchema(schema, { target: "draft-7", io: "output" }) as JsonSchema;
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== "object") return node;
    const out: JsonSchema = {};
    for (const [k, v] of Object.entries(node)) {
      if (!KEEP.has(k)) continue;
      if (k === "properties") {
        out[k] = Object.fromEntries(Object.entries(v as JsonSchema).map(([pk, pv]) => [pk, walk(pv)]));
      } else {
        out[k] = walk(v);
      }
    }
    if (out.type === "object") {
      out.additionalProperties = false;
      out.required = Object.keys((out.properties as JsonSchema) ?? {});
    }
    return out;
  };
  return walk(raw) as JsonSchema;
}
