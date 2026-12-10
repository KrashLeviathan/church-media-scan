import { z } from "zod";
import { searchGoogleBooks } from "./providers/googleBooks.js";
import { searchOpenLibrary } from "./providers/openLibrary.js";
import type { CatalogRecord, FetchLike } from "./types.js";

/**
 * GET /api/lookup?q=<title and creator>&type=<book|movie|...>&isbn=<optional>
 *
 * Returns public catalog metadata used to ground the AI analysis. Nothing about
 * the caller is stored or logged; responses are CDN-cacheable because they
 * only depend on the (non-sensitive) query string.
 */
export const LookupQuery = z.object({
  q: z.string().trim().min(1).max(200),
  type: z.enum(["book", "movie", "tv", "game", "music", "other"]).default("book"),
  isbn: z
    .string()
    .trim()
    .transform((s) => s.replace(/[-\s]/g, ""))
    .pipe(z.string().regex(/^(\d{9}[\dXx]|\d{13})$/))
    .optional(),
});

export interface LookupDeps {
  fetch: FetchLike;
  openLibraryBaseUrl: string;
  googleBooksBaseUrl: string;
  timeoutMs?: number;
}

export interface LookupResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

const BASE_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
};

export async function handleLookup(
  req: { method: string; query: Record<string, unknown> },
  deps: LookupDeps,
): Promise<LookupResponse> {
  if (req.method !== "GET") {
    return { status: 405, headers: { ...BASE_HEADERS, Allow: "GET" }, body: { error: "method_not_allowed" } };
  }
  // Express parses repeated params into arrays; only accept single strings.
  const flat = Object.fromEntries(
    Object.entries(req.query).filter(([, v]) => typeof v === "string"),
  );
  const parsed = LookupQuery.safeParse(flat);
  if (!parsed.success) {
    return { status: 400, headers: { ...BASE_HEADERS, "Cache-Control": "no-store" }, body: { error: "invalid_query" } };
  }
  const { q, type, isbn } = parsed.data;

  const results: CatalogRecord[] = [];
  const sources: { name: string; ok: boolean }[] = [];
  if (type === "book") {
    const timeoutMs = deps.timeoutMs ?? 5000;
    const settled = await Promise.allSettled([
      searchOpenLibrary({ q, isbn }, { fetch: deps.fetch, baseUrl: deps.openLibraryBaseUrl, timeoutMs }),
      searchGoogleBooks({ q, isbn }, { fetch: deps.fetch, baseUrl: deps.googleBooksBaseUrl, timeoutMs }),
    ]);
    ["openlibrary", "googlebooks"].forEach((name, i) => {
      const outcome = settled[i]!;
      sources.push({ name, ok: outcome.status === "fulfilled" });
      if (outcome.status === "fulfilled") results.push(...outcome.value);
    });
  }
  // TODO: add movie/TV/game catalogs (e.g. TMDB, IGDB) here. Keep their API keys
  // server-side with `defineSecret()` so they never reach the browser.

  const allFailed = sources.length > 0 && sources.every((s) => !s.ok);
  return {
    status: allFailed ? 502 : 200,
    headers: {
      ...BASE_HEADERS,
      "Cache-Control": allFailed ? "no-store" : "public, max-age=3600, s-maxage=86400",
    },
    body: { query: { q, type, isbn: isbn ?? null }, results, sources },
  };
}
