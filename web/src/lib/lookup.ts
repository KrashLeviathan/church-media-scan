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
