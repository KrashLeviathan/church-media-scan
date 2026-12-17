import { z } from "zod";
import { isQuick, Source, type AnyReport, type MediaType } from "./schema";

/**
 * Follow-up questions about a guide or quick check (see FollowUpCard and askFollowUp in scan.ts).
 * The questions and answers stay in this browser tab: kept in sessionStorage so a reload or Back
 * keeps them, never saved with the guide or sent to our servers, and gone when the tab closes.
 */

export const FollowUpEntry = z.object({
  question: z.string().max(5000),
  answer: z.string().max(20_000),
  onTopic: z.boolean(),
  sources: z.array(Source).max(12),
  searched: z.boolean(),
});
export type FollowUpEntry = z.infer<typeof FollowUpEntry>;

const STORAGE_PREFIX = "cms.followUps.v1.";
/** Most questions a tab keeps per guide (the oldest go first). */
const MAX_KEPT = 50;

/** A 53-bit string hash (cyrb53), as hex; not for security, just a stable short key. */
function hash53(text: string, seed: number): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

/**
 * A key for a guide, the same wherever it's opened (the scan flow, its share link, History): from when
 * it was made and its title, or for the oldest guides without a time, from the whole guide. The
 * included AI counts follow-up questions per guide by it (hashed again on the server), and this tab
 * keeps the questions under it.
 */
export function followUpGuideKey(report: AnyReport, generatedAt?: string): string {
  const text = generatedAt ? `${generatedAt}\n${report.media.title}` : JSON.stringify(report);
  return `g-${hash53(text, 1)}${hash53(text, 2)}`;
}

function session(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function loadFollowUps(guide: string): FollowUpEntry[] {
  try {
    const parsed = z.array(FollowUpEntry).safeParse(JSON.parse(session()?.getItem(STORAGE_PREFIX + guide) ?? "[]"));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

export function saveFollowUps(guide: string, entries: FollowUpEntry[]): void {
  try {
    session()?.setItem(STORAGE_PREFIX + guide, JSON.stringify(entries.slice(-MAX_KEPT)));
  } catch {
    // Full or disabled storage: the thread just won't survive a reload.
  }
}

/** Questions to start from, by kind of media; they cost nothing until one is asked. */
const SUGGESTIONS: Record<MediaType, string[]> = {
  movie: ["Which scenes might I want to skip?", "Is it OK for a sensitive younger child?", "What could we talk about after watching?"],
  tv: ["Which seasons or episodes need the most care?", "Is it OK for a sensitive younger child?", "What could we talk about after watching?"],
  book: ["Which parts might I want to read first?", "Is it OK for a sensitive younger reader?", "What could we talk about after reading?"],
  game: ["Does it have online chat or in-game purchases?", "Is it OK for a younger child?", "What could we talk about while playing?"],
  music: ["Which songs need the most care?", "Is there a clean version?", "What could we talk about after listening?"],
  other: ["What should I check before sharing it?", "Is it OK for a sensitive younger child?", "What could we talk about together?"],
};

export function suggestedQuestions(report: AnyReport): string[] {
  const list = SUGGESTIONS[report.media.mediaType] ?? SUGGESTIONS.other;
  // A quick check explains less, so start with the age it suggests.
  return isQuick(report) ? ["Why this suggested age?", ...list.slice(0, 2)] : list;
}
