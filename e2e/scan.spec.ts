import { expect, test, type Page, type Request, type Route } from "@playwright/test";
import { sampleDecisionAnswers, sampleIdentification, sampleQuickDraft, sampleReport } from "../web/src/lib/testFixtures";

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

type Kind = "identification" | "research" | "report" | "quick" | "decisions";
const ANSWERS = { identification: sampleIdentification, quick: sampleQuickDraft, report: sampleReport, decisions: sampleDecisionAnswers };
const answer = (kind: Kind) => (kind === "research" ? "Research notes: Plugged In says ..." : JSON.stringify(ANSWERS[kind]));
const isResearch = (body: string) => body.includes("You research the content");
/** A quick check's one search request. */
const isQuick = (body: string) => body.includes("quick answers");

/** Fake each provider's API at the network layer so no real AI calls (or keys) are used. */
const PROVIDERS = {
  anthropic: {
    label: "Anthropic (Claude)",
    key: "sk-ant-e2e-secret-key",
    pattern: "https://api.anthropic.com/**",
    kindOf: (body: string): Kind =>
      isQuick(body)
        ? "quick"
        : isResearch(body)
          ? "research"
          : body.includes('"identification') || body.includes("You identify")
            ? "identification"
            : "report",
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
      isQuick(body) ? "quick" : isResearch(body) ? "research" : JSON.parse(body).text.format.name === "identification" ? "identification" : "report",
    respond: (kind: Kind) => ({
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text: answer(kind) }] }],
    }),
  },
  gemini: {
    label: "Google (Gemini)",
    key: "AIza-e2e-secret-key",
    pattern: "https://generativelanguage.googleapis.com/**",
    kindOf: (body: string): Kind =>
      body.includes('"model":"gemini-decision-1"')
        ? "decisions"
        : isQuick(body)
          ? "quick"
          : isResearch(body)
            ? "research"
            : body.includes("You identify")
              ? "identification"
              : "report",
    // The quickest check with Gemini asks the Decisions API, which answers with probabilities only.
    respond: (kind: Kind) =>
      kind === "decisions"
        ? { answers: sampleDecisionAnswers, usage: { total_input_tokens: 800, total_output_tokens: 0 } }
        : { candidates: [{ content: { parts: [{ text: answer(kind) }] }, finishReason: "STOP" }] },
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
    // First visit: no key yet, so the general privacy note, and the scan page leads to AI settings.
    await expect(page.locator("footer")).toContainText("Your photos aren't saved");
    await page.getByTestId("get-started").click();
    await page.getByLabel("Provider", { exact: true }).selectOption({ label: provider.label });
    await page.getByLabel("API key", { exact: true }).fill(provider.key);
    await page.getByRole("button", { name: "Done" }).click();
    // With their own key, the note says the photos and key go straight to the provider.
    await expect(page.locator("footer")).toContainText("Your photos and key never touch our servers");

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
    // The address bar shows the share link, and the tab the guide's title.
    await expect(page).toHaveURL(shareUrl);
    await expect(page).toHaveTitle(`${sampleReport.media.title}: a parent's guide – Media Scan`);
    // Back to the confirm page, at its own address; Forward to the guide at its link again.
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Is this right?" })).toBeVisible();
    await expect(page).toHaveURL(/127\.0\.0\.1:5002\/confirm$/);
    await expect(page).toHaveTitle("Confirm the title – Media Scan");
    await page.goForward();
    await expect(page).toHaveURL(shareUrl);
    // A reload there keeps the scan flow's page, not the page for opening someone's link.
    await page.reload();
    await expect(report.getByText("Substitutionary atonement")).toBeVisible();
    // "Scan something else" goes back to the scan page's address.
    await page.getByRole("button", { name: "Scan something else" }).click();
    await expect(page).toHaveURL(/127\.0\.0\.1:5002\/$/);
    await expect(page).toHaveTitle("Media Scan for Parents");
    await page.goBack();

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
    await expect(spousePage.getByTestId("guide-expires")).toContainText("Expires ");
    await expect(spousePage.getByRole("heading", { level: 1 })).toHaveText(sampleReport.media.title);
    // Whoever opens it can say whether it helped.
    const feedback = spousePage.getByTestId("feedback");
    await feedback.getByRole("button", { name: "Yes" }).click();
    await expect(feedback.getByTestId("feedback-status")).toContainText("Thanks!");
    await expect(feedback.getByRole("button", { name: "Yes" })).toHaveAttribute("aria-pressed", "true");
    expect(aiRequests.filter((u) => !u.startsWith("https://covers.openlibrary.org"))).toEqual([]);
    await other.close();
  });
}

for (const [id, provider] of Object.entries(PROVIDERS)) {
  test(`quickest stop: one step to a quick check, shared by link, then the full guide (${id})`, async ({ page, browser }) => {
    const calls = await fakeProvider(page, provider);
    const security = watchSecurity(page, provider.key);

    await page.goto("/");
    await page.getByTestId("get-started").click();
    await page.getByLabel("Provider", { exact: true }).selectOption({ label: provider.label });
    await page.getByLabel("API key", { exact: true }).fill(provider.key);
    await page.getByRole("button", { name: "Done" }).click();
    const slider = page.getByRole("slider", { name: "How thorough?" });
    // A full guide by default.
    await expect(slider).toHaveValue("3");
    await expect(page.getByRole("list", { name: "Progress" })).toHaveText(/Scan.*Confirm.*Guide/);
    await slider.fill("1");
    await expect(page.getByTestId("level-picker")).toContainText("Quickest");
    await expect(page.getByRole("list", { name: "Progress" })).toHaveText(/Scan.*Quick check/);

    await page.getByTestId("photo-input").setInputFiles({ name: "cover.png", mimeType: "image/png", buffer: PNG_1PX });

    // No confirm step: straight to the dashboard, with its accuracy warning.
    const report = page.getByTestId("report");
    await expect(report.getByRole("heading", { level: 1 })).toHaveText(sampleQuickDraft.media.title);
    await expect(report.getByTestId("quick-warning")).toContainText("less accurate");
    await expect(report.getByTestId("quick-answers")).toContainText("Same-sex relationships or gender identity themes");
    await expect(report.getByTestId("quick-levels").getByRole("listitem").filter({ hasText: "Violence & gore" })).toContainText("Moderate");
    // Gemini reads the cover, then asks its Decisions API; the others search and answer in one request.
    const fast: Kind[] = id === "gemini" ? ["identification", "decisions"] : ["quick"];
    expect(calls).toEqual(fast);
    if (id === "gemini") await expect(report.getByTestId("quick-warning")).toContainText("Gemini Decision 1");

    await expect(page.getByTestId("share-status")).toContainText("Saved until");
    const shareUrl = await page.getByTestId("share-url").inputValue();
    expect(security.leaks).toEqual([]);
    expect(security.cspErrors).toEqual([]);

    // The link opens the quick check on another browser, still labelled as one.
    const other = await browser.newContext();
    const spousePage = await other.newPage();
    await spousePage.goto(shareUrl);
    await expect(spousePage.getByTestId("quick-warning")).toBeVisible();
    await expect(spousePage.getByRole("heading", { level: 1 })).toHaveText(sampleQuickDraft.media.title);
    await other.close();

    // From the quick check to a full guide: the confirm step, filled in.
    await page.getByRole("button", { name: "Get the full guide" }).click();
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue(sampleQuickDraft.media.title);
    await page.getByRole("button", { name: "Review it" }).click();
    await expect(report.getByText("Substitutionary atonement")).toBeVisible();
    expect(calls).toEqual([...fast, "research", "report"]);
    // Saved, so the address is its share link. (A reload in the moment the save lands and the address
    // changes can lose the page's history entry in Chromium; a guide still saving is reloaded as one.)
    await expect(page.getByTestId("share-status")).toContainText("Saved until");
    await expect(page).toHaveURL(await page.getByTestId("share-url").inputValue());

    // A reload keeps the guide; the slider stays where it was for next time.
    await page.reload();
    await expect(report.getByText("Substitutionary atonement")).toBeVisible();
    await page.getByRole("button", { name: "Scan something else" }).click();
    await expect(slider).toHaveValue("1");
    // The key was kept only in memory, so it needs entering again.
    await page.getByTestId("get-started").click();
    await page.getByLabel("API key", { exact: true }).fill(provider.key);
    await page.getByRole("button", { name: "Done" }).click();

    // The second stop: one request that searches and answers, whatever the provider.
    await slider.fill("2");
    await page.getByLabel("…or search by title").fill("lion witch wardrobe");
    await page.getByRole("button", { name: "Check" }).click();
    await expect(report.getByTestId("quick-answers")).toBeVisible();
    expect(calls).toEqual([...fast, "research", "report", "quick"]);
  });
}

test("typed lookup works without a photo", async ({ page }) => {
  await fakeProvider(page, PROVIDERS.openai);
  await page.goto("/");
  await page.getByTestId("get-started").click();
  await page.getByLabel("Provider", { exact: true }).selectOption({ label: PROVIDERS.openai.label });
  await page.getByLabel("API key", { exact: true }).fill(PROVIDERS.openai.key);
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByLabel("…or search by title").fill("lion witch wardrobe");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Is this right?" })).toBeVisible();
});

test("a first visit opens on the scan page, and its buttons lead to AI settings", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle("Media Scan for Parents");
  // Settings start closed; the search's button says how to get started instead of "Search".
  await expect(page.getByLabel("API key", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Search", exact: true })).toHaveCount(0);
  const getStarted = page.getByRole("button", { name: "Sign in or add your own AI key to get started" });
  await page.getByLabel("…or search by title").fill("lion witch wardrobe");
  await getStarted.click();
  // Settings open at the top, with focus, and the typed title is still there for afterwards.
  await expect(page.getByLabel("API key", { exact: true })).toBeInViewport();
  await expect(page.locator("#ai-settings")).toBeFocused();
  await expect(page.getByLabel("…or search by title")).toHaveValue("lion witch wardrobe");
  await page.getByLabel("API key", { exact: true }).fill(PROVIDERS.openai.key);
  await page.getByRole("button", { name: "Done" }).click();
  await expect(getStarted).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Search", exact: true })).toBeEnabled();

  // The photo button does the same while there's no key.
  await page.reload();
  await page.locator(".camera-button").click();
  await expect(page.getByLabel("API key", { exact: true })).toBeVisible();
});

test("a scan error shows right below the button that was clicked, and is announced", async ({ page }) => {
  // The provider refuses every request.
  await page.route(PROVIDERS.openai.pattern, (route) =>
    route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers: CORS })
      : route.fulfill({ status: 401, headers: CORS, body: JSON.stringify({ error: { message: "bad key" } }) }),
  );
  await page.goto("/");
  await page.getByTestId("get-started").click();
  await page.getByLabel("Provider", { exact: true }).selectOption({ label: PROVIDERS.openai.label });
  await page.getByLabel("API key", { exact: true }).fill(PROVIDERS.openai.key);
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByLabel("…or search by title").fill("lion witch wardrobe");
  const lookUp = page.getByRole("button", { name: "Search", exact: true });
  await lookUp.click();

  // The message is where the person is looking.
  const alert = page.getByRole("alert");
  await expect(alert).toBeVisible();
  await expect(alert).toBeInViewport();
  // Measured together: the page may still be scrolling the message into view.
  const gap = await alert.evaluate((el) => {
    const button = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Search")!;
    return el.getBoundingClientRect().top - button.getBoundingClientRect().bottom;
  });
  expect(gap).toBeGreaterThan(0);

  // The same with a photo: below the photo button instead.
  await page.getByTestId("photo-input").setInputFiles({ name: "cover.png", mimeType: "image/png", buffer: PNG_1PX });
  // Polled: the title's message is there until the photo's replaces it, and the scan page makes way
  // for "Identifying" in between. Read in one go, so the page can't change halfway.
  const place = () =>
    page.evaluate(() => {
      const alert = document.querySelector("[role=alert]");
      const camera = document.querySelector(".camera-button");
      const divider = document.querySelector(".divider");
      if (!alert || !camera || !divider) return null;
      const top = alert.getBoundingClientRect().top;
      return { belowCamera: top > camera.getBoundingClientRect().top, aboveDivider: top < divider.getBoundingClientRect().top };
    });
  await expect.poll(place).toEqual({ belowCamera: true, aboveDivider: true });
});

test("API key is not persisted unless the user opts in", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("get-started").click();
  await page.getByLabel("API key", { exact: true }).fill("sk-ant-should-not-persist");
  await page.getByRole("button", { name: "Done" }).click();
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  expect(stored).not.toContain("sk-ant-should-not-persist");
  await page.reload();
  await page.getByTestId("get-started").click();
  await expect(page.getByLabel("API key", { exact: true })).toHaveValue("");
});

test("links that carry a whole guide in the #fragment don't open a guide", async ({ page }) => {
  await page.goto("/r#1.c3RpbGwgbm90IGEgZ3VpZGU");
  await expect(page.getByTestId("report")).toHaveCount(0);
  await expect(page).toHaveURL(/127\.0\.0\.1:5002\/$/);
});

test("when saving fails there's no link, the guide can still go as text, and saving can be tried again", async ({ page }) => {
  await fakeProvider(page, PROVIDERS.gemini);
  let refuse = true;
  await page.route("**/api/guides", (route) =>
    refuse && route.request().method() === "POST"
      ? route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { message: "Saving is unavailable." } }) })
      : route.fallback(),
  );
  await page.goto("/");
  await page.getByTestId("get-started").click();
  await page.getByLabel("API key", { exact: true }).fill(PROVIDERS.gemini.key);
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByLabel("…or search by title").fill("lion witch wardrobe");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("button", { name: "Review it" }).click();

  await expect(page.getByTestId("share-status")).toContainText("Saving is unavailable. There's no link until it's saved");
  await expect(page.getByTestId("share-url")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy link" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Copy as text" })).toBeEnabled();
  await expect(page.getByRole("link", { name: "Email" })).toHaveAttribute("href", /^mailto:/);
  expect(page.url()).not.toContain("#");

  refuse = false;
  await page.getByTestId("retry-save").click();
  await expect(page.getByTestId("share-status")).toContainText("Saved until");
  await expect(page.getByTestId("retry-save")).toHaveCount(0);
  const shareUrl = await page.getByTestId("share-url").inputValue();
  expect(shareUrl).toMatch(/\/r\/[\w-]{16}$/);
  await expect(page).toHaveURL(shareUrl);
});

test("a guest's history is their own; opening a shared link adds it to the opener's; deleting it removes it everywhere", async ({ page, browser }) => {
  await fakeProvider(page, PROVIDERS.gemini);
  await page.goto("/history");
  await expect(page.getByTestId("history-empty")).toBeVisible();
  await expect(page.getByTestId("guest-history-note")).toBeVisible();

  await page.goto("/");
  await page.getByTestId("get-started").click();
  await page.getByLabel("API key", { exact: true }).fill(PROVIDERS.gemini.key);
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByLabel("…or search by title").fill("lion witch wardrobe");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("button", { name: "Review it" }).click();
  await expect(page.getByTestId("share-status")).toContainText("Saved until");
  const shareUrl = await page.getByTestId("share-url").inputValue();
  // The guide says how thorough it was: the slider's default, the standard guide.
  await expect(page.getByTestId("thoroughness")).toHaveText("Thoroughness: Standard Guide");
  // And when it expires, across from that.
  await expect(page.getByTestId("guide-expires")).toContainText("Expires ");
  // Screen readers hear the longer form.
  await expect(page.getByTestId("guide-expires")).toContainText("This content expires on ");

  // And a quick check, for the history's filters.
  await page.getByRole("button", { name: "Scan something else" }).click();
  await page.getByRole("slider", { name: "How thorough?" }).fill("2");
  await page.getByLabel("…or search by title").fill("lion witch wardrobe");
  await page.getByRole("button", { name: "Check" }).click();
  await expect(page.getByTestId("share-status")).toContainText("Saved until");
  await expect(page.getByTestId("thoroughness")).toHaveText("Thoroughness: Quick + Web");

  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("link", { name: "History", exact: true }).click();
  const list = page.getByTestId("history-list");
  await expect(list.getByRole("listitem")).toHaveCount(2);
  // Each says how thorough it was.
  await expect(list.getByTestId("history-level")).toHaveText(["Quick + Web", "Standard Guide"]);
  // Filter by kind, and search by title or author.
  await page.getByRole("button", { name: "Quick checks (1)" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list).toContainText("Quick + Web");
  await page.getByRole("button", { name: "Full guides (1)" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list).not.toContainText("Quick + Web");
  await page.getByRole("button", { name: "All (2)" }).click();
  await page.getByRole("searchbox", { name: "Search your guides" }).fill("lewis lion");
  await expect(list.getByRole("listitem")).toHaveCount(2);
  // It also matches the year, the kind of media and the tier.
  await page.getByRole("searchbox", { name: "Search your guides" }).fill("book 1950 standard guide");
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list.getByTestId("history-level")).toHaveText("Standard Guide");
  await page.getByRole("searchbox", { name: "Search your guides" }).fill("hobbit");
  await expect(page.getByTestId("history-no-match")).toBeVisible();
  await page.getByRole("button", { name: "Show all" }).click();
  // Leave only the full guide for the rest of the test.
  page.once("dialog", (d) => void d.accept());
  await list.getByRole("listitem").filter({ hasText: "Quick + Web" }).getByRole("button", { name: /^Delete / }).click();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list.getByRole("link", { name: sampleReport.media.title })).toHaveAttribute("href", new URL(shareUrl).pathname);
  await expect(list).toContainText("Expires in 29 days");
  await expect(list).not.toContainText("Shared with you");

  // Opening your own link doesn't add it twice.
  await page.goto(shareUrl);
  // It's their own, so no banner; the guide still says when it expires.
  await expect(page.getByTestId("guide-expires")).toBeVisible();
  await expect(page.getByTestId("shared-note")).toHaveCount(0);

  // A friend opens the link on another browser: it joins their history, marked as shared.
  const other = await browser.newContext();
  const friend = await other.newPage();
  await friend.goto(shareUrl);
  await expect(friend.getByRole("heading", { level: 1 })).toHaveText(sampleReport.media.title);
  await expect(friend.getByTestId("in-history")).toContainText("created by another user and is available in your History");
  await expect(friend.getByTestId("thoroughness")).toHaveText("Thoroughness: Standard Guide");
  await expect(friend.getByTestId("shared-note")).toBeVisible();
  await friend.getByRole("link", { name: "your History" }).click();
  const friendList = friend.getByTestId("history-list");
  await expect(friendList.getByRole("link", { name: sampleReport.media.title })).toBeVisible();
  await expect(friendList).toContainText("Shared with you");

  // When the owner deletes it, it leaves the friend's list and the link stops working.
  await page.goto("/history");
  await expect(list).toHaveCount(1);
  page.once("dialog", (d) => void d.accept());
  await list.getByRole("button", { name: `Delete ${sampleReport.media.title}` }).click();
  await expect(page.getByTestId("history-empty")).toBeVisible();
  await friend.reload();
  await expect(friend.getByTestId("history-empty")).toBeVisible();
  await friend.goto(shareUrl);
  await expect(friend.getByRole("heading", { name: "This guide isn't available" })).toBeVisible();
  await other.close();
});

test("removing a shared guide from your list leaves it for its owner", async ({ page, browser }) => {
  const owner = await browser.newContext();
  const ownerPage = await owner.newPage();
  await ownerPage.goto("/history");
  const id = await ownerPage.evaluate(async (report) => {
    const key = "o".repeat(43);
    localStorage.setItem("cms.guestKey.v1", key);
    const res = await fetch("/api/guides", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Guest-Key": key },
      body: JSON.stringify({ payload: { report, model: "gemini-e2e", generatedAt: new Date().toISOString() } }),
    });
    return ((await res.json()) as { id: string }).id;
  }, sampleReport);

  await page.goto(`/r/${id}`);
  await expect(page.getByTestId("in-history")).toBeVisible();
  await page.goto("/history");
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: `Remove ${sampleReport.media.title} from your list` }).click();
  await expect(page.getByText(`Removed “${sampleReport.media.title}” from your list.`)).toBeVisible();
  await expect(page.getByTestId("history-empty")).toBeVisible();

  await ownerPage.reload();
  await expect(ownerPage.getByTestId("history-list")).toContainText(sampleReport.media.title);
  await page.goto(`/r/${id}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(sampleReport.media.title);
  await owner.close();
});
