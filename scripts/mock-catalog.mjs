// A tiny stand-in for Open Library and Google Books, so emulator tests are
// deterministic and never depend on (or hammer) the real public APIs.
import http from "node:http";

export const MOCK_BOOK = {
  title: "The Lion, the Witch and the Wardrobe",
  author: "C. S. Lewis",
};

export function startMockCatalog(port = 0) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    res.setHeader("content-type", "application/json");
    if (url.pathname === "/search.json") {
      const q = (url.searchParams.get("q") ?? url.searchParams.get("isbn") ?? "").toLowerCase();
      const docs = q.includes("lion")
        ? [{ key: "/works/OL1W", title: MOCK_BOOK.title, author_name: [MOCK_BOOK.author], first_publish_year: 1950, subject: ["Fantasy"], cover_i: 1 }]
        : [];
      return res.end(JSON.stringify({ docs }));
    }
    if (url.pathname === "/books/v1/volumes") {
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      if (q.includes("fail")) {
        res.statusCode = 500;
        return res.end("{}");
      }
      const items = q.includes("lion")
        ? [{ volumeInfo: { title: MOCK_BOOK.title, authors: [MOCK_BOOK.author], publishedDate: "1950", description: "Four children find a magical land.", maturityRating: "NOT_MATURE" } }]
        : [];
      return res.end(JSON.stringify({ items }));
    }
    res.statusCode = 404;
    res.end("{}");
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const { port: actual } = server.address();
      resolve({ url: `http://127.0.0.1:${actual}`, close: () => new Promise((r) => server.close(r)) });
    });
  });
}
