import type { MediaType } from "./schema";

/** Mirrors functions/src/types.ts CatalogRecord. */
export interface CatalogRecord {
  source: "openlibrary" | "googlebooks";
  title: string;
  authors: string[];
  year: number | null;
  isbn: string | null;
  description: string | null;
  subjects: string[];
  pageCount: number | null;
  maturityRating: string | null;
  coverUrl: string | null;
  infoUrl: string | null;
}

/** Public catalog lookup through our Cloud Function. Sends only the title/creator, never keys or images. */
export async function lookupCatalog(
  q: string,
  type: MediaType,
  isbn?: string,
  signal?: AbortSignal,
): Promise<CatalogRecord[]> {
  if (type !== "book" || !q.trim()) return [];
  const params = new URLSearchParams({ q: q.slice(0, 200), type });
  if (isbn && /^[\dXx-]{10,17}$/.test(isbn)) params.set("isbn", isbn);
  try {
    const res = await fetch(`/api/lookup?${params}`, { signal });
    if (!res.ok) return [];
    const data = (await res.json()) as { results?: CatalogRecord[] };
    return Array.isArray(data.results) ? data.results : [];
  } catch {
    return []; // catalog data is a nice-to-have; the AI analysis still works without it
  }
}

const LEADING_ARTICLE = /^(the|a|an)\s+/;

/** Lowercased words only, without a leading article or a ": subtitle" / "(Book 1)". */
export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/\s*[:(\[].*$/, "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(LEADING_ARTICLE, "");
}

/**
 * Keeps only catalog records for the identified work. The ISBN the AI gives can
 * be wrong, and then the catalogs return another book entirely; its cover and
 * description must not reach the Confirm step or the review.
 */
export function matchingRecords(records: CatalogRecord[], title: string): CatalogRecord[] {
  const want = normalizeTitle(title);
  if (!want) return [];
  return records.filter((r) => {
    const got = normalizeTitle(r.title);
    if (!got) return false;
    if (got === want) return true;
    // Allow a few extra words ("Dungeon Critters" vs "Dungeon Critters Vol 1"), on whole
    // words only, as long as the shorter title is at least half the longer one. "Dungeon" must
    // not match "Dungeon Crawler Carl".
    const [short, long] = got.length < want.length ? [got, want] : [want, got];
    const words = (t: string) => t.split(" ").length;
    return (
      short.length >= 4 && words(short) * 2 >= words(long) && ` ${long} `.includes(` ${short} `)
    );
  });
}
