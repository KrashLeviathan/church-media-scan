import { z } from "zod";
import { Report } from "./schema";

/**
 * Sharing without a database: the whole report is compressed into the URL
 * *fragment* (everything after `#`). Browsers never send the fragment to a
 * server, so a shared report is visible only to people who have the link —
 * it is not stored or logged anywhere by this app.
 */
export const SHARE_PATH = "/r";
const VERSION = "1";
const MAX_ENCODED_CHARS = 60_000;
const MAX_JSON_BYTES = 200_000;

export const SharePayload = z.object({
  report: Report,
  generatedAt: z.string().max(40),
  model: z.string().max(80),
});
export type SharePayload = z.infer<typeof SharePayload>;

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream, limit = Infinity): Promise<Uint8Array> {
  const reader = new Response(bytes as BodyInit).body!.pipeThrough(stream).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      throw new Error("payload too large");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

export async function encodeShareFragment(payload: SharePayload): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify(SharePayload.parse(payload)));
  const compressed = await pipe(json, new CompressionStream("deflate-raw"));
  return `${VERSION}.${toBase64Url(compressed)}`;
}

export async function buildShareUrl(payload: SharePayload, origin = window.location.origin): Promise<string> {
  return `${origin}${SHARE_PATH}#${await encodeShareFragment(payload)}`;
}

/** Decode an untrusted fragment. Returns null for anything malformed, oversized or tampered with. */
export async function decodeShareFragment(fragment: string): Promise<SharePayload | null> {
  const raw = fragment.replace(/^#/, "");
  const [version, data] = raw.split(".", 2);
  if (version !== VERSION || !data || raw.length > MAX_ENCODED_CHARS || !/^[\w-]+$/.test(data)) return null;
  try {
    const json = await pipe(fromBase64Url(data), new DecompressionStream("deflate-raw"), MAX_JSON_BYTES);
    const parsed = SharePayload.safeParse(JSON.parse(new TextDecoder().decode(json)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const LEVEL_EMOJI = { none: "✅", mild: "🟢", moderate: "🟠", significant: "🔴" } as const;

/** Plain-text version for pasting into a text message or email. */
export function reportToText(report: Report, url?: string): string {
  const { media, audience, worldview } = report;
  const lines = [
    `${media.title}${media.creator ? ` — ${media.creator}` : ""}${media.year ? ` (${media.year})` : ""}`,
    "",
    report.bottomLine,
    "",
    `Suggested age: ${audience.suggestedMinimumAge}+${audience.officialRating ? ` (rated ${audience.officialRating})` : ""}`,
    "",
    "Content:",
    ...report.contentAreas.map((c) => `${LEVEL_EMOJI[c.level]} ${c.category}: ${c.level}`),
  ];
  if (worldview.positives.length) lines.push("", "Worth celebrating:", ...worldview.positives.map((p) => `+ ${p.theme}`));
  if (worldview.concerns.length) lines.push("", "Worth discussing:", ...worldview.concerns.map((p) => `! ${p.theme}`));
  if (url) lines.push("", `Full guide: ${url}`);
  lines.push("", "AI-generated summary. Please verify before deciding.");
  return lines.join("\n");
}
