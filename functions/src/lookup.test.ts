import { describe, expect, it, vi } from "vitest";
import { handleLookup, type LookupDeps } from "./lookup.js";
import type { FetchLike } from "./types.js";

const openLibraryFixture = {
  docs: [
    {
      key: "/works/OL27479W",
      title: "The Lion, the Witch and the Wardrobe",
      author_name: ["C. S. Lewis"],
      first_publish_year: 1950,
      isbn: ["9780064404990"],
      subject: ["Fantasy", "Christian allegory"],
      cover_i: 123,
    },
  ],
};
const googleBooksFixture = {
  items: [
    {
      volumeInfo: {
        title: "The Lion, the Witch and the Wardrobe",
        authors: ["C. S. Lewis"],
        publishedDate: "1994-07-08",
        description: "<p>Four children <b>step</b> through a wardrobe.</p>",
        maturityRating: "NOT_MATURE",
        imageLinks: { thumbnail: "http://books.google.com/books/content?id=abc" },
        industryIdentifiers: [{ type: "ISBN_13", identifier: "9780064404990" }],
        infoLink: "javascript:alert(1)",
      },
    },
  ],
};

function deps(impl: FetchLike): LookupDeps {
  return { fetch: impl, openLibraryBaseUrl: "https://ol.test", googleBooksBaseUrl: "https://gb.test" };
}

const okFetch: FetchLike = async (url) => ({
  ok: true,
  status: 200,
  json: async () => (url.startsWith("https://ol.test") ? openLibraryFixture : googleBooksFixture),
});

describe("handleLookup", () => {
  it("rejects non-GET methods", async () => {
    const res = await handleLookup({ method: "POST", query: {} }, deps(okFetch));
    expect(res.status).toBe(405);
  });

  it("rejects missing or oversized queries", async () => {
    expect((await handleLookup({ method: "GET", query: {} }, deps(okFetch))).status).toBe(400);
    expect((await handleLookup({ method: "GET", query: { q: "x".repeat(201) } }, deps(okFetch))).status).toBe(400);
    expect((await handleLookup({ method: "GET", query: { q: "a", isbn: "nope" } }, deps(okFetch))).status).toBe(400);
  });

  it("ignores array-valued params", async () => {
    const res = await handleLookup({ method: "GET", query: { q: ["a", "b"] } }, deps(okFetch));
    expect(res.status).toBe(400);
  });

  it("normalizes and sanitizes catalog records", async () => {
    const res = await handleLookup({ method: "GET", query: { q: "lion witch wardrobe" } }, deps(okFetch));
    expect(res.status).toBe(200);
    const body = res.body as { results: Array<Record<string, unknown>> };
    expect(body.results).toHaveLength(2);
    const [ol, gb] = body.results;
    expect(ol).toMatchObject({ source: "openlibrary", year: 1950, coverUrl: "https://covers.openlibrary.org/b/id/123-M.jpg" });
    expect(gb).toMatchObject({
      source: "googlebooks",
      description: "Four children step through a wardrobe.",
      coverUrl: "https://books.google.com/books/content?id=abc",
      infoUrl: null, // javascript: URL dropped
      maturityRating: "NOT_MATURE",
    });
    expect(res.headers["Cache-Control"]).toContain("max-age");
  });

  it("searches by ISBN and by title when an ISBN is given, without duplicates", async () => {
    const spy = vi.fn(okFetch);
    const res = await handleLookup(
      { method: "GET", query: { q: "dungeon critters", isbn: "978-0-06-440499-0" } },
      deps(spy),
    );
    const urls = spy.mock.calls.map((c) => c[0]);
    expect(urls.some((u) => u.includes("isbn=9780064404990"))).toBe(true);
    expect(urls.some((u) => u.includes("q=isbn%3A9780064404990"))).toBe(true);
    // A wrong ISBN points at a different book, so the title search always runs too.
    expect(urls.filter((u) => u.includes("q=dungeon+critters"))).toHaveLength(2);
    // okFetch answers both searches with the same record; it is kept once per catalog.
    expect((res.body as { results: unknown[] }).results).toHaveLength(2);
  });

  it("returns partial results when one catalog fails, 502 when all fail", async () => {
    const halfFetch: FetchLike = async (url) =>
      url.startsWith("https://ol.test") ? { ok: false, status: 500, json: async () => ({}) } : okFetch(url);
    const partial = await handleLookup({ method: "GET", query: { q: "x" } }, deps(halfFetch));
    expect(partial.status).toBe(200);
    expect((partial.body as { results: unknown[] }).results).toHaveLength(1);

    const failing: FetchLike = async () => {
      throw new Error("network down");
    };
    const failed = await handleLookup({ method: "GET", query: { q: "x" } }, deps(failing));
    expect(failed.status).toBe(502);
    expect(failed.headers["Cache-Control"]).toBe("no-store");
  });

  it("skips catalog calls for non-book media", async () => {
    const spy = vi.fn(okFetch);
    const res = await handleLookup({ method: "GET", query: { q: "Some Movie", type: "movie" } }, deps(spy));
    expect(res.status).toBe(200);
    expect(spy).not.toHaveBeenCalled();
  });
});
