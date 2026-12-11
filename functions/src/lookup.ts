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
    const ol = { fetch: deps.fetch, baseUrl: deps.openLibraryBaseUrl, timeoutMs };
    const gb = { fetch: deps.fetch, baseUrl: deps.googleBooksBaseUrl, timeoutMs };
    // An AI-supplied ISBN can be wrong (and then points at a different book), so
    // always search by title too. The browser keeps only records whose title matches.
    const queries = isbn ? [{ q, isbn }, { q }] : [{ q }];
    const providers: { name: string; search: () => Promise<CatalogRecord[]>[] }[] = [
      { name: "openlibrary", search: () => queries.map((query) => searchOpenLibrary(query, ol)) },
      { name: "googlebooks", search: () => queries.map((query) => searchGoogleBooks(query, gb)) },
    ];
    const settled = await Promise.all(providers.map((p) => Promise.allSettled(p.search())));
    const seen = new Set<string>();
    providers.forEach(({ name }, i) => {
      const outcomes = settled[i]!;
      sources.push({ name, ok: outcomes.some((o) => o.status === "fulfilled") });
      for (const o of outcomes) {
        if (o.status !== "fulfilled") continue;
        for (const r of o.value) {
          const key = `${r.source}|${r.infoUrl ?? r.title}|${r.isbn ?? ""}`;
          if (seen.has(key)) continue;
          seen.add(key);
          results.push(r);
        }
      }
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
