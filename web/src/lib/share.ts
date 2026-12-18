import { z } from "zod";
import { LEVEL_INFO, LEVELS, type Level } from "./routing";
import { AnyReport, categoryLabel, isQuick, type MediaType, QUICK_LEVELS, QUICK_QUESTIONS, type QuickReport, type Report } from "./schema";
import { ratingLabel } from "./rating";

/** A guide as it is saved and shared: the report plus how it was made. */
export const SharePayload = z.object({
  /** A full guide, or a quick check from fast mode. */
  report: AnyReport,
  generatedAt: z.string().max(40),
  model: z.string().max(80),
  /** The scan page's slider stop it was made at (1 to 4); older guides have none. */
  level: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
});
export type SharePayload = z.infer<typeof SharePayload>;

const LEVEL_EMOJI = { none: "✅", mild: "🟢", moderate: "🟠", significant: "🔴", unknown: "❔" } as const;

const LEVEL_TEXT = { none: "None", mild: "Mild", moderate: "Moderate", significant: "Significant", unknown: "Not verified" } as const;
const MEDIA_TEXT = { book: "Book", movie: "Movie", tv: "TV show", game: "Video game", music: "Music", other: "Media" } as const;

type Meta = { model?: string; generatedAt?: string; level?: Level };

/** "Thoroughness: Best", for the plain-text versions. */
const thoroughness = (level?: Level) => (level && LEVELS.includes(level) ? `Thoroughness: ${LEVEL_INFO[level].name} (${level} of ${LEVELS.length})` : null);

/** " (Rated PG-13)" after the suggested age, for a recognized rating only (see lib/rating.ts). */
const ratedText = (raw: string, mediaType: MediaType) => {
  const label = ratingLabel(raw, mediaType);
  return label ? ` (${label})` : "";
};

/** Drops a blank line that follows another. */
const tidy = (lines: string[]) => lines.filter((l, i, all) => !(l === "" && all[i - 1] === "")).join("\n");

/** The whole guide (or quick check) as plain text, for pasting into a text message or email. */
export function reportToText(report: AnyReport, url?: string, meta?: Meta): string {
  return isQuick(report) ? quickToText(report, url, meta) : guideToText(report, url, meta);
}

/** Share titles: "<title>: a parent's guide", or "...: a quick check" for fast mode. */
export function shareTitle(report: AnyReport): string {
  return `${report.media.title}: ${isQuick(report) ? "a quick check" : "a parent's guide"}`;
}

const ANSWER_TEXT = { yes: "Yes", no: "No", unsure: "Not sure" } as const;
const ANSWER_EMOJI = { yes: "⚠️", no: "✅", unsure: "❔" } as const;

function quickToText(report: QuickReport, url?: string, meta?: Meta): string {
  const { media } = report;
  const note = (n: string, source: string) => [...(n ? [`  ${n}`] : []), ...(source ? [`  Source: ${source}`] : [])];
  const lines = [
    `${media.title}${media.creator ? ` — ${media.creator}` : ""}${media.year ? ` (${media.year})` : ""}`,
    `${MEDIA_TEXT[media.mediaType] ?? "Media"} · Quick check (less thorough than a full guide${report.method === "decisions" ? "; likelihoods from the AI's own knowledge, no web search" : ""})`,
    ...(thoroughness(meta?.level) ? [thoroughness(meta?.level)!] : []),
    "",
    "BOTTOM LINE",
    report.bottomLine,
    "",
    `Suggested age: ${report.suggestedMinimumAge}+${ratedText(report.officialRating, media.mediaType)}`,
    "",
    "QUICK ANSWERS",
    ...(Object.keys(QUICK_QUESTIONS) as (keyof typeof QUICK_QUESTIONS)[]).flatMap((id) => {
      const q = report.questions[id];
      return [`${ANSWER_EMOJI[q.answer]} ${QUICK_QUESTIONS[id]}? ${ANSWER_TEXT[q.answer]}`, ...note(q.note, q.source)];
    }),
    "",
    "HOW MUCH",
    ...(Object.keys(QUICK_LEVELS) as (keyof typeof QUICK_LEVELS)[]).flatMap((id) => {
      const l = report.levels[id];
      return [`${LEVEL_EMOJI[l.level]} ${QUICK_LEVELS[id]}: ${LEVEL_TEXT[l.level]}`, ...note(l.note, l.source)];
    }),
    "",
    "THROUGH A CHRISTIAN LENS",
    report.faith,
    "",
    `Confidence: ${report.confidence}${report.caveats ? `. ${report.caveats}` : ""}`,
  ];
  if (report.sources.length) lines.push("", "Pages the AI read:", ...report.sources.map((s) => `- ${s.title}: ${s.url}`));
  if (url) lines.push("", `Quick check: ${url}`);
  const made = [meta?.model, meta?.generatedAt?.slice(0, 10)].filter(Boolean).join(", ");
  lines.push("", `AI-generated quick check${made ? ` (${made})` : ""}. A quick check can miss things; please verify before deciding.`);
  return tidy(lines);
}

function guideToText(report: Report, url?: string, meta?: Meta): string {
  const { media, audience, worldview } = report;
  const points = (list: typeof worldview.positives, mark: string) =>
    list.flatMap((p) => [`${mark} ${p.theme}${p.scripture ? ` (${p.scripture})` : ""}`, `  ${p.explanation}`]);

  const lines = [
    `${media.title}${media.creator ? ` — ${media.creator}` : ""}${media.year ? ` (${media.year})` : ""}`,
    `${MEDIA_TEXT[media.mediaType] ?? "Media"} · A parent's guide`,
    ...(thoroughness(meta?.level) ? [thoroughness(meta?.level)!] : []),
    "",
    media.summary,
    "",
    "BOTTOM LINE",
    report.bottomLine,
    "",
    `Suggested age: ${audience.suggestedMinimumAge}+${ratedText(audience.officialRating, media.mediaType)}`,
    audience.ageNote,
    "",
    "WHAT'S IN IT",
    ...report.contentAreas.flatMap((c) => [
      `${LEVEL_EMOJI[c.level]} ${categoryLabel(c.category)}: ${LEVEL_TEXT[c.level]}`,
      `  ${c.details}`,
      ...(c.evidence ? [`  Source: ${c.evidence}`] : []),
    ]),
    "",
    "THROUGH A CHRISTIAN LENS",
    worldview.overview,
  ];
  if (worldview.positives.length) lines.push("", "Worth celebrating:", ...points(worldview.positives, "+"));
  lines.push("", "Worth discussing:", ...(worldview.concerns.length ? points(worldview.concerns, "!") : ["Nothing here stood out as a concern."]));
  if (report.discussionQuestions.length) {
    lines.push("", "TALK ABOUT IT", ...report.discussionQuestions.map((q, i) => `${i + 1}. ${q}`));
  }
  lines.push("", `Confidence: ${report.confidence}${report.caveats ? `. ${report.caveats}` : ""}`);
  if (report.sources.length) lines.push("", "Pages the AI read:", ...report.sources.map((s) => `- ${s.title}: ${s.url}`));
  if (url) lines.push("", `Full guide: ${url}`);
  const made = [meta?.model, meta?.generatedAt?.slice(0, 10)].filter(Boolean).join(", ");
  lines.push("", `AI-generated guide${made ? ` (${made})` : ""}. Please verify before deciding.`);
  return tidy(lines);
}
