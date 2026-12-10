import type { CatalogRecord, ProviderOptions } from "../types.js";
import { fetchJson, parseYear, safeHttpsUrl, stringArray, clampText } from "../util.js";

interface OpenLibraryDoc {
  key?: string;
  title?: string;
  author_name?: string[];
  first_publish_year?: number;
  isbn?: string[];
  subject?: string[];
  number_of_pages_median?: number;
  cover_i?: number;
  first_sentence?: string[];
}

const FIELDS = "key,title,author_name,first_publish_year,isbn,subject,number_of_pages_median,cover_i,first_sentence";

export async function searchOpenLibrary(
  query: { q: string; isbn?: string },
  opts: ProviderOptions,
): Promise<CatalogRecord[]> {
  const params = new URLSearchParams({ fields: FIELDS, limit: "3" });
  if (query.isbn) params.set("isbn", query.isbn);
  else params.set("q", query.q);
  const data = (await fetchJson(opts.fetch, `${opts.baseUrl}/search.json?${params}`, opts.timeoutMs)) as {
    docs?: OpenLibraryDoc[];
  };
  return (data.docs ?? []).slice(0, 3).flatMap((doc): CatalogRecord[] => {
    const title = clampText(doc.title, 300);
    if (!title) return [];
    return [
      {
        source: "openlibrary",
        title,
        authors: stringArray(doc.author_name, 5),
        year: parseYear(doc.first_publish_year),
        isbn: stringArray(doc.isbn, 1, 20)[0] ?? null,
        description: clampText(doc.first_sentence?.[0], 600),
        subjects: stringArray(doc.subject, 12, 60),
        pageCount: typeof doc.number_of_pages_median === "number" ? doc.number_of_pages_median : null,
        maturityRating: null,
        coverUrl:
          typeof doc.cover_i === "number" ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg` : null,
        infoUrl: typeof doc.key === "string" ? safeHttpsUrl(`https://openlibrary.org${doc.key}`) : null,
      },
    ];
  });
}
