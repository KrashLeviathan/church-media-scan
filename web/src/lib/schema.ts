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
  "Drugs, alcohol & smoking",
  "Spiritual & occult content",
  "Attitudes & behavior",
  "Consumerism",
] as const;

const Point = z.object({
  theme: z.string().describe("Short label, e.g. 'Self-sacrifice' or 'Mocking faith'"),
  explanation: z.string().describe("1-3 sentences tied to specifics in the work"),
  scripture: z.string().describe("A relevant Bible reference such as 'Philippians 4:8', or empty string"),
});

/** Step 2: the parent-facing guide. Everything here may be shared, so it must not contain personal data. */
export const Report = z.object({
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
        level: z.enum(["none", "mild", "moderate", "significant"]),
        details: z.string().describe("Concrete, non-graphic description of what is present"),
      }),
    )
    .describe("One entry per category, in the listed order"),
  worldview: z.object({
    overview: z.string().describe("How the work's big story and values compare with a Christian worldview"),
    positives: z.array(Point).describe("Things that align with a Christian worldview (truth, goodness, beauty, virtue)"),
    concerns: z.array(Point).describe("Things that conflict with a Christian worldview or need a parent's guidance"),
  }),
  discussionQuestions: z.array(z.string()).describe("3-5 questions a parent could ask their child"),
  bottomLine: z.string().describe("2-3 sentence takeaway for a busy parent"),
  confidence: Confidence.describe("How confident you are in the details above"),
  caveats: z.string().describe("What you are unsure about or could not verify; empty string if none"),
});
export type Report = z.infer<typeof Report>;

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
