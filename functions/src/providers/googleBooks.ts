import type { CatalogRecord, ProviderOptions } from "../types.js";
import { clampText, fetchJson, parseYear, safeHttpsUrl, stringArray } from "../util.js";

interface VolumeInfo {
  title?: string;
  subtitle?: string;
  authors?: string[];
  publishedDate?: string;
  description?: string;
  categories?: string[];
  pageCount?: number;
  maturityRating?: string;
  imageLinks?: { thumbnail?: string; smallThumbnail?: string };
  industryIdentifiers?: { type?: string; identifier?: string }[];
  infoLink?: string;
}

export async function searchGoogleBooks(
  query: { q: string; isbn?: string },
  opts: ProviderOptions,
): Promise<CatalogRecord[]> {
  const params = new URLSearchParams({
    q: query.isbn ? `isbn:${query.isbn}` : query.q,
    maxResults: "3",
    printType: "books",
  });
  const data = (await fetchJson(opts.fetch, `${opts.baseUrl}/books/v1/volumes?${params}`, opts.timeoutMs)) as {
    items?: { volumeInfo?: VolumeInfo }[];
  };
  return (data.items ?? []).slice(0, 3).flatMap((item): CatalogRecord[] => {
    const v = item.volumeInfo ?? {};
    const title = clampText(v.subtitle ? `${v.title}: ${v.subtitle}` : v.title, 300);
    if (!title) return [];
    const isbn =
      v.industryIdentifiers?.find((i) => i.type === "ISBN_13")?.identifier ??
      v.industryIdentifiers?.find((i) => i.type === "ISBN_10")?.identifier;
    return [
      {
        source: "googlebooks",
        title,
        authors: stringArray(v.authors, 5),
        year: parseYear(v.publishedDate),
        isbn: clampText(isbn, 20),
        description: clampText(v.description, 1200),
        subjects: stringArray(v.categories, 12, 60),
        pageCount: typeof v.pageCount === "number" ? v.pageCount : null,
        maturityRating: clampText(v.maturityRating, 20),
        coverUrl: safeHttpsUrl(v.imageLinks?.thumbnail ?? v.imageLinks?.smallThumbnail),
        infoUrl: safeHttpsUrl(v.infoLink),
      },
    ];
  });
}
