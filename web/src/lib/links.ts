import type { MediaType } from "./schema";

export interface ReviewLink {
  label: string;
  href: string;
}

/**
 * Links to independent review sites. We link out rather than scrape: neither site
 * offers a public API, and their reviews are worth reading in full.
 */
export function reviewLinks(title: string, mediaType: MediaType): ReviewLink[] {
  const q = encodeURIComponent(title.trim().slice(0, 150));
  if (!q) return [];
  const links: ReviewLink[] = [
    { label: "Common Sense Media", href: `https://www.commonsensemedia.org/search/${q}` },
    { label: "Plugged In (Focus on the Family)", href: `https://www.pluggedin.com/?s=${q}` },
  ];
  if (mediaType === "book") links.push({ label: "Open Library", href: `https://openlibrary.org/search?q=${q}` });
  return links;
}
