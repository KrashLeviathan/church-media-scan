import { expect, test, type Page } from "@playwright/test";
import { sampleIdentification, sampleQuickDraft, sampleReport } from "../web/src/lib/testFixtures";

// Each page of the scan flow has its own address and browser history entry, so Back and Forward move
// between the scan page (/), the confirm page (/confirm), the guide and the quick check (/r/<key>).

const KEY = "AIza-e2e-secret-key";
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

/**
 * A fake Gemini. `hold` keeps AI requests waiting until it's released; `fail` makes them fail.
 */
async function fakeGemini(page: Page) {
  const state = { fail: false, hold: null as Promise<void> | null };
  await page.route("https://generativelanguage.googleapis.com/**", async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    if (req.method() === "GET") {
      return route.fulfill({ status: 200, headers: CORS, body: JSON.stringify({ models: [{ name: "models/gemini-e2e", supportedGenerationMethods: ["generateContent"] }] }) });
    }
    if (state.hold) await state.hold;
    if (state.fail) {
      return route.fulfill({ status: 403, headers: CORS, body: JSON.stringify({ error: { code: 403, message: "boom", status: "PERMISSION_DENIED" } }) }).catch(() => {});
    }
    const body = req.postData() ?? "";
    const text = body.includes("quick answers")
      ? JSON.stringify(sampleQuickDraft)
      : body.includes("You research the content")
        ? "Research notes: Plugged In says ..."
        : body.includes("You identify")
          ? JSON.stringify(sampleIdentification)
          : JSON.stringify(sampleReport);
    // The page may have gone by the time a held request is answered.
    await route
      .fulfill({ status: 200, headers: CORS, body: JSON.stringify({ candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }] }) })
      .catch(() => {});
  });
  await page.route("https://covers.openlibrary.org/**", (route) => route.abort());
  return state;
}

/** Opens /about, then the scan page with a key set (in memory), so Back from the first scan page leaves for /about. */
async function start(page: Page, level: "1" | "2" | "3" | "4") {
  await page.goto("/about");
  await page.goto("/");
  await page.getByTestId("get-started").click();
  await page.getByLabel("API key", { exact: true }).fill(KEY);
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByRole("slider", { name: "How thorough?" }).fill(level);
}

const progress = (page: Page) => page.getByRole("list", { name: "Progress" }).locator('[aria-current="step"]');

test("Back and Forward move through scan, confirm and the guide", async ({ page }) => {
  await fakeGemini(page);
  await start(page, "4");
  await page.getByLabel("…or search by title").fill("lion witch wardrobe");
  await page.getByRole("button", { name: "Search", exact: true }).click();

  const title = page.getByLabel("Title", { exact: true });
  await expect(title).toHaveValue(sampleIdentification.title);
  await expect(progress(page)).toContainText("Confirm");
  await expect(page).toHaveURL(/\/confirm$/);
  // A corrected title is what Back from the guide comes back to.
  await title.fill("The Lion, the Witch and the Wardrobe (corrected)");
  await page.getByRole("button", { name: "Review it" }).click();
  const heading = page.getByTestId("report").getByRole("heading", { level: 1 });
  await expect(heading).toHaveText(sampleReport.media.title);
  // The first save can wait for the functions emulator to start.
  await expect(page.getByTestId("share-status")).toContainText("Saved until", { timeout: 15_000 });

  await page.goBack();
  await expect(progress(page)).toContainText("Confirm");
  await expect(title).toHaveValue("The Lion, the Witch and the Wardrobe (corrected)");

  await page.goBack();
  await expect(progress(page)).toContainText("Scan");
  await expect(page).toHaveURL(/:\d+\/$/);
  await expect(page.getByLabel("…or search by title")).toHaveValue("lion witch wardrobe");

  await page.goBack();
  await expect(page).toHaveURL(/\/about$/);

  await page.goForward();
  await expect(page.getByRole("button", { name: "Search", exact: true })).toBeVisible();
  await page.goForward();
  await expect(title).toHaveValue("The Lion, the Witch and the Wardrobe (corrected)");
  await page.goForward();
  await expect(heading).toHaveText(sampleReport.media.title);
  await expect(page.getByTestId("share-status")).toContainText("Saved until");

  // Another page of the site, then Back: the guide is still there, saved, and so is the way back to it.
  await page.getByRole("link", { name: "your history" }).click();
  await expect(page).toHaveURL(/\/history$/);
  await page.goBack();
  await expect(heading).toHaveText(sampleReport.media.title);
  await expect(page.getByTestId("share-status")).toContainText("Saved until");
  await page.goBack();
  await expect(title).toHaveValue("The Lion, the Witch and the Wardrobe (corrected)");
});

test("Back from a quick check returns to the scan page; Back from its full guide's confirm page returns to it", async ({ page }) => {
  await fakeGemini(page);
  await start(page, "2");
  await page.getByLabel("…or search by title").fill("lion witch wardrobe");
  await page.getByRole("button", { name: "Check" }).click();
  const answers = page.getByTestId("quick-answers");
  await expect(answers).toBeVisible();
  await expect(progress(page)).toContainText("Quick check");

  // The scan page as it was left: the slider, and the title that was typed.
  await page.goBack();
  await expect(page.getByRole("button", { name: "Check" })).toBeVisible();
  await expect(page.getByRole("slider", { name: "How thorough?" })).toHaveValue("2");
  await expect(page.getByLabel("…or search by title")).toHaveValue("lion witch wardrobe");

  await page.goForward();
  await expect(answers).toBeVisible();
  await page.getByRole("button", { name: "Get the full guide" }).click();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(sampleQuickDraft.media.title);
  await page.goBack();
  await expect(answers).toBeVisible();

  // "Scan something else" is a new page too: Back returns to the quick check.
  await page.getByRole("button", { name: "Scan something else" }).click();
  await expect(page.getByLabel("…or search by title")).toHaveValue("");
  await page.goBack();
  await expect(answers).toBeVisible();
});

test("Back while the AI works cancels it and stays on the site; Cancel does the same", async ({ page }) => {
  const ai = await fakeGemini(page);
  await start(page, "4");
  let release!: () => void;
  ai.hold = new Promise((r) => (release = r));

  await page.getByLabel("…or search by title").fill("lion witch wardrobe");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("Looking it up")).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("button", { name: "Search", exact: true })).toBeVisible();
  release();
  // The cancelled lookup's answer, had it come, doesn't move the page on.
  await page.waitForTimeout(500);
  await expect(page.getByRole("button", { name: "Search", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Is this right?" })).toHaveCount(0);

  // On to the confirm page, then cancel the review with its own button: back to the confirm page.
  ai.hold = null;
  await page.getByLabel("…or search by title").fill("lion witch wardrobe");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Is this right?" })).toBeVisible();
  ai.hold = new Promise((r) => (release = r));
  await page.getByRole("button", { name: "Review it" }).click();
  // With their own key it runs in this page, which says so.
  await expect(page.locator(".busy")).toContainText("Keep this page open until it's done.");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("heading", { name: "Is this right?" })).toBeVisible();
  release();

  // Back from there: the scan page, then the page before the site.
  await page.goBack();
  await expect(page.getByRole("button", { name: "Search", exact: true })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/about$/);
});

test("a failed scan shows its error on the scan page, and Back still leaves the site from there", async ({ page }) => {
  const ai = await fakeGemini(page);
  await start(page, "2");
  ai.fail = true;
  await page.getByLabel("…or search by title").fill("lion witch wardrobe");
  await page.getByRole("button", { name: "Check" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("button", { name: "Check" })).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/about$/);
});

test("the logo always opens a new scan page, from the guide or the confirm page, and a reload keeps it", async ({ page }) => {
  await fakeGemini(page);
  await start(page, "4");
  const lookUp = page.getByRole("button", { name: "Search", exact: true });
  const confirmHeading = page.getByRole("heading", { name: "Is this right?" });
  const logo = page.getByRole("link", { name: /Media Scan/ });
  const home = /127\.0\.0\.1:5002\/$/;
  // A new scan page is a new document, so the key (kept in memory only) is gone: once sign-in has
  // settled, signed out, its button leads to AI settings. While sign-in is still loading it reads
  // "Search", so waiting for that would only pass when the check happened to be slow.
  const newScanPage = async () => {
    await expect(page.getByTestId("get-started")).toBeVisible();
    await expect(page.getByLabel("…or search by title")).toHaveValue("");
    await expect(page).toHaveURL(home);
  };

  await page.getByLabel("…or search by title").fill("lion witch wardrobe");
  await lookUp.click();
  await page.getByRole("button", { name: "Review it" }).click();
  await expect(page.getByTestId("report")).toBeVisible();
  await logo.click();
  await newScanPage();

  await page.goBack();
  await expect(page.getByTestId("report")).toBeVisible();
  await page.goBack();
  await expect(confirmHeading).toBeVisible();
  await logo.click();
  await newScanPage();
  await page.reload();
  await newScanPage();

  // The confirm page reloads as itself; its address alone, with no history entry, is the scan page.
  await page.goBack();
  await expect(confirmHeading).toBeVisible();
  await page.reload();
  await expect(confirmHeading).toBeVisible();
  await page.goto("/about");
  await page.goto("/confirm");
  await newScanPage();
});

test("a confirm page whose photo no longer loads shows no image rather than a broken one", async ({ page }) => {
  await fakeGemini(page);
  await start(page, "4");
  await page.getByTestId("photo-input").setInputFiles({ name: "cover.png", mimeType: "image/png", buffer: PNG_1PX });
  const title = page.getByLabel("Title", { exact: true });
  await expect(title).toHaveValue(sampleIdentification.title);
  const photo = page.getByAltText("Your photo");
  await expect(photo).toBeVisible();
  // The browser drops the photo's preview while the guide is open (as it may after a reload or a long while).
  const src = await photo.getAttribute("src");
  await page.evaluate((url) => URL.revokeObjectURL(url!), src);

  await page.getByRole("button", { name: "Review it" }).click();
  await expect(page.getByTestId("report").getByRole("heading", { level: 1 })).toHaveText(sampleReport.media.title);
  await page.goBack();
  await expect(title).toHaveValue(sampleIdentification.title);
  await expect(page.locator(".confirm img")).toHaveCount(0);
});
