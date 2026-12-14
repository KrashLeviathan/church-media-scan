import type { MediaType } from "./schema";

/**
 * The AI's "official rating" comes back in all sorts of forms ("PG-13", "Rated T for Teen", "Ages
 * 8-12", "Clean", "none"), and next to the year it was more confusing than useful. Only a rating from
 * a ratings board this kind of media actually gets is shown, and always as "Rated ...".
 */
const MOVIE = ["G", "PG", "PG-13", "R", "NC-17"];
const TV = ["TV-Y", "TV-Y7", "TV-Y7-FV", "TV-G", "TV-PG", "TV-14", "TV-MA"];
const ESRB: Record<string, string> = {
  EC: "Early Childhood",
  E: "Everyone",
  "E10+": "Everyone 10+",
  T: "Teen",
  M: "Mature 17+",
  AO: "Adults Only",
};

/** "Rated PG-13", "Rated T (Teen)", "Rated PEGI 12", "Explicit lyrics", or null when it isn't a recognized rating. */
export function ratingLabel(raw: string, mediaType: MediaType): string | null {
  const text = raw
    .toUpperCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(RATED|RATING|MPAA|MPA|ESRB|US)\b|:/g, " ")
    .trim();
  if (mediaType === "music") return /^EXPLICIT\b/.test(text) || /PARENTAL ADVISORY/.test(text) ? "Explicit lyrics" : null;
  const pegi = /^PEGI\s*(3|7|12|16|18)\b/.exec(text);
  if (pegi && mediaType === "game") return `Rated PEGI ${pegi[1]}`;
  const first = text.split(/[\s,;]+/)[0] ?? "";
  if (mediaType === "game") return first in ESRB ? `Rated ${first} (${ESRB[first]})` : null;
  if ((mediaType === "movie" || mediaType === "tv") && (MOVIE.includes(first) || TV.includes(first))) return `Rated ${first}`;
  return null;
}
