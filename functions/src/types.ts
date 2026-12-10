/** A normalized metadata record from a public catalog (no user data). */
export interface CatalogRecord {
  source: "openlibrary" | "googlebooks";
  title: string;
  authors: string[];
  year: number | null;
  isbn: string | null;
  description: string | null;
  subjects: string[];
  pageCount: number | null;
  /** Publisher-supplied maturity flag (Google Books only): "NOT_MATURE" | "MATURE". */
  maturityRating: string | null;
  coverUrl: string | null;
  infoUrl: string | null;
}

export type FetchLike = (input: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export interface ProviderOptions {
  fetch: FetchLike;
  baseUrl: string;
  timeoutMs: number;
}
