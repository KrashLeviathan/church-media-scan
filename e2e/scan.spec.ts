import { expect, test, type Page, type Request, type Route } from "@playwright/test";
import { encodeShareFragment } from "../web/src/lib/share";
import { sampleIdentification, sampleReport } from "../web/src/lib/testFixtures";

// A valid 1x1 PNG; the app re-encodes it to JPEG in the browser before sending.
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "content-type": "application/json",
};

type Kind = "identification" | "research" | "report";
const answer = (kind: Kind) =>
  kind === "research" ? "Research notes: Plugged In says ..." : JSON.stringify(kind === "identification" ? sampleIdentification : sampleReport);
const isResearch = (body: string) => body.includes("You research the content");

/** Fake each provider's API at the network layer so no real AI calls (or keys) are used. */
const PROVIDERS = {
  anthropic: {
    label: "Anthropic (Claude)",
    key: "sk-ant-e2e-secret-key",
    pattern: "https://api.anthropic.com/**",
    kindOf: (body: string): Kind =>
      isResearch(body) ? "research" : body.includes('"identification') || body.includes("You identify") ? "identification" : "report",
    respond: (kind: Kind) => ({
      id: "msg_e2e",
      type: "message",
      role: "assistant",
      model: "claude-opus-5-5",
      content: [{ type: "text", text: answer(kind) }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    }),
  },
  openai: {
    label: "OpenAI (GPT)",
    key: "sk-e2e-secret-key",
    pattern: "https://api.openai.com/**",
    kindOf: (body: string): Kind =>
      isResearch(body) ? "research" : JSON.parse(body).text.format.name === "identification" ? "identification" : "report",
    respond: (kind: Kind) => ({
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text: answer(kind) }] }],
    }),
  },
  gemini: {
    label: "Google (Gemini)",
    key: "AIza-e2e-secret-key",
    pattern: "https://generativelanguage.googleapis.com/**",
    kindOf: (body: string): Kind => (isResearch(body) ? "research" : body.includes("You identify") ? "identification" : "report"),
    respond: (kind: Kind) => ({ candidates: [{ content: { parts: [{ text: answer(kind) }] }, finishReason: "STOP" }] }),
  },
} as const;

async function fakeProvider(page: Page, p: (typeof PROVIDERS)[keyof typeof PROVIDERS]) {
  const calls: Kind[] = [];
  await page.route(p.pattern, async (route: Route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    // Settings asks Gemini which models the key can use; that isn't an AI call.
    if (req.method() === "GET") {
      return route.fulfill({ status: 200, headers: CORS, body: JSON.stringify({ models: [{ name: "models/gemini-e2e", supportedGenerationMethods: ["generateContent"] }] }) });
    }
    const kind = p.kindOf(req.postData() ?? "");
    calls.push(kind);
    return route.fulfill({ status: 200, headers: CORS, body: JSON.stringify(p.respond(kind)) });
  });
  // Don't fetch real cover images during tests.
  await page.route("https://covers.openlibrary.org/**", (route) => route.abort());
  return calls;
}

function watchSecurity(page: Page, secret: string) {
  const leaks: string[] = [];
  const cspErrors: string[] = [];
  page.on("request", (req: Request) => {
    const url = new URL(req.url());
    if (url.hostname !== "127.0.0.1") return;
    const haystack = [req.url(), JSON.stringify(req.headers()), req.postData() ?? ""].join("\n");
    if (haystack.includes(secret)) leaks.push(req.url());
  });
  page.on("console", (msg) => {
    if (msg.type() === "error" && /Content Security Policy/i.test(msg.text())) cspErrors.push(msg.text());
  });
  return { leaks, cspErrors };
}

for (const [id, provider] of Object.entries(PROVIDERS)) {
  test(`scan → confirm → report → share with ${id}`, async ({ page, browser }) => {
    const calls = await fakeProvider(page, provider);
    const security = watchSecurity(page, provider.key);

    await page.goto("/");
    // First visit: settings open because there is no key yet.
    await page.getByLabel("Provider", { exact: true }).selectOption({ label: provider.label });
    await page.getByLabel("API key", { exact: true }).fill(provider.key);
    await page.getByRole("button", { name: "Done" }).click();

    await page.getByTestId("photo-input").setInputFiles({ name: "cover.png", mimeType: "image/png", buffer: PNG_1PX });

    await expect(page.getByRole("heading", { name: "Is this right?" })).toBeVisible();
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue(sampleIdentification.title);
    // Catalog data comes from the emulated Cloud Function (backed by the mock catalog).
    await expect(page.getByText("Four children find a magical land.")).toBeVisible();

    await page.getByRole("button", { name: "Review it" }).click();
    const report = page.getByTestId("report");
    await expect(report.getByRole("heading", { level: 1 })).toHaveText(sampleReport.media.title);
    await expect(report.getByText("Substitutionary atonement")).toBeVisible();
    expect(calls).toEqual(["identification", "research", "report"]);

    // The guide is saved for 30 days, so the share link is short.
    await expect(page.getByTestId("share-status")).toContainText("Saved until");
    const shareUrl = await page.getByTestId("share-url").inputValue();
    expect(shareUrl).toMatch(/^http:\/\/127\.0\.0\.1:5002\/r\/[\w-]{16}$/);
    expect(shareUrl).not.toContain(provider.key);

    // The API key must never be sent to our own origin, and the CSP must not block the app.
    expect(security.leaks).toEqual([]);
    expect(security.cspErrors).toEqual([]);

    // Open the shared link in a fresh context (like a spouse's phone): no key, no AI calls.
    const other = await browser.newContext();
    const spousePage = await other.newPage();
    const aiRequests: string[] = [];
    spousePage.on("request", (r) => {
      if (!r.url().startsWith("http://127.0.0.1")) aiRequests.push(r.url());
    });
    await spousePage.goto(shareUrl);
    await expect(spousePage.getByText(/This link works until/)).toBeVisible();
    await expect(spousePage.getByRole("heading", { level: 1 })).toHaveText(sampleReport.media.title);
    expect(aiRequests.filter((u) => !u.startsWith("https://covers.openlibrary.org"))).toEqual([]);
    await other.close();
  });
}

test("typed lookup works without a photo", async ({ page }) => {
  await fakeProvider(page, PROVIDERS.openai);
  await page.goto("/");
  await page.getByLabel("Provider", { exact: true }).selectOption({ label: PROVIDERS.openai.label });
  await page.getByLabel("API key", { exact: true }).fill(PROVIDERS.openai.key);
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByLabel("…or type a title").fill("lion witch wardrobe");
  await page.getByRole("button", { name: "Look up" }).click();
  await expect(page.getByRole("heading", { name: "Is this right?" })).toBeVisible();
});

test("API key is not persisted unless the user opts in", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("API key", { exact: true }).fill("sk-ant-should-not-persist");
  await page.getByRole("button", { name: "Done" }).click();
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  expect(stored).not.toContain("sk-ant-should-not-persist");
  await page.reload();
  await expect(page.getByLabel("API key", { exact: true })).toHaveValue("");
});

test("a broken or tampered share link shows a friendly message", async ({ page }) => {
  await page.goto("/r#1.this-is-not-a-real-report");
  await expect(page.getByRole("heading", { name: "This link doesn't work" })).toBeVisible();
});

test("older links that carry the whole guide still open", async ({ page }) => {
  const fragment = await encodeShareFragment({ report: sampleReport, model: "gemini-e2e", generatedAt: "2026-12-01T00:00:00Z" });
  await page.goto(`/r#${fragment}`);
  await expect(page.getByText("Someone shared this guide with you.")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(sampleReport.media.title);
});

test("a guest's guides are listed only on their own browser, and deleting one breaks its link", async ({ page, browser }) => {
  await fakeProvider(page, PROVIDERS.gemini);
  await page.goto("/history");
  await expect(page.getByTestId("history-empty")).toBeVisible();
  await expect(page.getByTestId("guest-history-note")).toBeVisible();

  await page.goto("/");
  await page.getByLabel("API key", { exact: true }).fill(PROVIDERS.gemini.key);
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByLabel("…or type a title").fill("lion witch wardrobe");
  await page.getByRole("button", { name: "Look up" }).click();
  await page.getByRole("button", { name: "Review it" }).click();
  await expect(page.getByTestId("share-status")).toContainText("Saved until");
  const shareUrl = await page.getByTestId("share-url").inputValue();

  await page.getByRole("link", { name: "History", exact: true }).click();
  const list = page.getByTestId("history-list");
  await expect(list.getByRole("link", { name: sampleReport.media.title })).toHaveAttribute("href", new URL(shareUrl).pathname);
  await expect(list).toContainText("deleted in 29 days");

  // Another browser can open the guide by its link, but its history is its own.
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await otherPage.goto(shareUrl);
  await expect(otherPage.getByRole("heading", { level: 1 })).toHaveText(sampleReport.media.title);
  await otherPage.goto("/history");
  await expect(otherPage.getByTestId("history-empty")).toBeVisible();
  await other.close();

  page.once("dialog", (d) => void d.accept());
  await list.getByRole("button", { name: `Delete ${sampleReport.media.title}` }).click();
  await expect(page.getByTestId("history-empty")).toBeVisible();
  await page.goto(shareUrl);
  await expect(page.getByRole("heading", { name: "This guide isn't available" })).toBeVisible();
});
