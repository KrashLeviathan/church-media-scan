import { expect, test, type Browser, type Page } from "@playwright/test";
import { mockWebSource, sampleReport } from "../web/src/lib/testFixtures";

// Sign-in and the included AI, against the Auth + Firestore emulators. The AI proxy forwards to
// scripts/mock-ai.mjs (see scripts/test-with-emulators.mjs), so no provider is called. That script
// runs the @included-ai test once per provider and says which in E2E_AI_PROVIDER.

const ADMIN = "admin@example.com"; // ADMIN_EMAILS in functions/.env.demo-church-media-scan
const AUTH_EMULATOR = "http://127.0.0.1:9099";
/** The Functions emulator: the app calls the `ai` function here directly, as it does in production. */
const FUNCTIONS_EMULATOR = "http://127.0.0.1:5001";
const AI_PROVIDER = process.env.E2E_AI_PROVIDER || "gemini";
/** An included-AI request, through the Hosting rewrite or straight to the function; group 1 is the provider. */
const AI_PATH = /^(?:\/api\/ai|\/[\w-]+\/us-central1\/ai)\/(\w+)\//;
const PROVIDER_HOSTS = ["api.anthropic.com", "api.openai.com", "generativelanguage.googleapis.com"];

const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

/**
 * The production CSP (served by the Hosting emulator) only allows Google's real sign-in hosts and the
 * real `ai` function. Add the local Auth and Functions emulators to it, and nothing else, so the rest
 * of the policy is still tested.
 */
async function allowEmulators(page: Page) {
  await page.route(
    (url) => url.origin === "http://127.0.0.1:5002",
    async (route) => {
      if (route.request().resourceType() !== "document") return route.fallback();
      const res = await route.fetch();
      const headers = res.headers();
      headers["content-security-policy"] = (headers["content-security-policy"] ?? "")
        .replace("connect-src 'self'", `connect-src 'self' ${AUTH_EMULATOR} ${FUNCTIONS_EMULATOR}`)
        .replace("frame-src 'self'", `frame-src 'self' ${AUTH_EMULATOR}`);
      await route.fulfill({ response: res, headers });
    },
  );
}

function watchCsp(page: Page) {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error" && /Content Security Policy/i.test(msg.text())) errors.push(msg.text());
  });
  return errors;
}

/** Completes the Auth emulator's stand-in for Google's account chooser. */
async function signInWithPopup(page: Page, email: string, start: () => Promise<void>) {
  const popupPromise = page.waitForEvent("popup");
  await start();
  const popup = await popupPromise;
  await popup.waitForLoadState();
  // Listen before clicking: the popup can close as soon as the account is chosen.
  const closed = popup.isClosed() ? Promise.resolve() : popup.waitForEvent("close");
  const existing = popup.locator("#accounts-list li", { hasText: email });
  if (await existing.count()) {
    await existing.first().click();
  } else {
    await popup.locator("#add-account-button button, #add-account-button").first().click();
    await popup.locator("#email-input").fill(email);
    await popup.locator("#display-name-input").fill(email.split("@")[0]!);
    await popup.locator("#sign-in").click();
  }
  await closed;
}

async function newPage(browser: Browser) {
  const context = await browser.newContext({ ...test.info().project.use });
  const page = await context.newPage();
  await allowEmulators(page);
  return page;
}

test("a signed-in person without access is told to ask an admin, and can still bring their own key", async ({ page }) => {
  const csp = watchCsp(page);
  await allowEmulators(page);
  await page.goto("/");
  const email = `no-access-${Date.now()}@example.com`;
  await page.getByTestId("get-started").click();
  await signInWithPopup(page, email, () => page.getByRole("button", { name: "Sign in with Google" }).click());

  await expect(page.getByTestId("no-access")).toContainText("Talk to an admin to get access");
  await expect(page.getByTestId("no-access")).toContainText(email);
  // Bring-your-own-key still works for them.
  await expect(page.getByLabel("API key", { exact: true })).toBeVisible();
  await expect(page.getByRole("radio", { name: /Included AI/ })).toHaveCount(0);
  expect(csp).toEqual([]);

  // The header still fits a phone screen with the account button added.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  // Signing out from the account menu.
  await page.getByRole("button", { name: `Menu, signed in as ${email}` }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Menu", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Account" }).getByRole("button", { name: "Sign in with Google" })).toBeVisible();
});

test(`an admin gives someone access; they scan with the included AI (${AI_PROVIDER}); the admin sees the usage`, { tag: "@included-ai" }, async ({ browser }) => {
  test.setTimeout(90_000);
  const email = `person-${Date.now()}@example.com`;

  // The person signs in first, so they appear in the admin's list.
  const person = await newPage(browser);
  await person.goto("/");
  await person.getByTestId("get-started").click();
  await signInWithPopup(person, email, () => person.getByRole("button", { name: "Sign in with Google" }).click());
  await expect(person.getByTestId("no-access")).toBeVisible();

  // The admin finds them and turns access on.
  const admin = await newPage(browser);
  const adminCsp = watchCsp(admin);
  await admin.goto("/admin");
  await signInWithPopup(admin, ADMIN, () => admin.getByRole("button", { name: "Sign in with Google" }).click());
  await expect(admin.getByRole("heading", { name: "People" })).toBeVisible();
  await admin.getByRole("searchbox", { name: "Search people" }).fill(email.slice(0, 12));
  const toggle = admin.getByRole("switch", { name: `Included AI access for ${email}` });
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  // Admins always have access; their own switch can't be turned off.
  await admin.getByRole("searchbox", { name: "Search people" }).fill(ADMIN);
  await expect(admin.getByRole("switch", { name: `Included AI access for ${ADMIN}` })).toBeDisabled();

  // The person reloads and can now scan with no key at all.
  const aiRequests: string[] = [];
  const providerRequests: string[] = [];
  const timings: { phase: string; level: number; via: string; outcome: string }[] = [];
  const personCsp = watchCsp(person);
  person.on("request", (r) => {
    const url = new URL(r.url());
    if (url.pathname === "/api/metrics/scan") timings.push(r.postDataJSON());
    if (PROVIDER_HOSTS.includes(url.hostname)) providerRequests.push(r.url());
    const ai = AI_PATH.exec(url.pathname);
    if (ai && r.method() === "POST") aiRequests.push(ai[1]!);
  });
  await person.reload();
  await person.getByRole("button", { name: `Menu, signed in as ${email}` }).click();
  await person.getByRole("button", { name: "AI settings" }).click();
  await expect(person.getByRole("radio", { name: /Included AI/ })).toBeChecked();
  await expect(person.getByLabel("API key", { exact: true })).toHaveCount(0);
  await person.getByRole("button", { name: "Done" }).click();

  await person.getByTestId("photo-input").setInputFiles({ name: "cover.png", mimeType: "image/png", buffer: PNG_1PX });
  await expect(person.getByRole("heading", { name: "Is this right?" })).toBeVisible();
  await person.getByRole("button", { name: "Review it" }).click();
  const report = person.getByTestId("report");
  await expect(report.getByRole("heading", { level: 1 })).toHaveText(sampleReport.media.title);
  // The research step's web search came back through the proxy in the provider's own shape.
  await expect(report.getByRole("link", { name: mockWebSource.title })).toHaveAttribute("href", mockWebSource.url);
  // Identify, research and write-up, all through our proxy; nothing goes to a provider from the browser.
  expect(aiRequests).toEqual([AI_PROVIDER, AI_PROVIDER, AI_PROVIDER]);
  await expect(person.getByTestId("share-status")).toContainText("Saved until");
  // Each part of the scan reported how long it took, and nothing else.
  await expect.poll(() => timings.map((t) => `${t.phase}:${t.outcome}`)).toEqual(["identify:ok", "guide:ok"]);
  expect(timings[1]).toEqual({ phase: "guide", level: 3, via: "included", provider: AI_PROVIDER, outcome: "ok", durationMs: expect.any(Number) });

  // They say the guide missed something.
  const comment = `Missed the dragon ${Date.now()}`;
  const feedback = person.getByTestId("feedback");
  await feedback.getByRole("button", { name: "Not really" }).click();
  await expect(feedback.getByTestId("feedback-status")).toContainText("Thanks!");
  await feedback.getByRole("checkbox", { name: "Missed something" }).check();
  await feedback.getByLabel(/Tell us more/).fill(comment);
  await feedback.getByRole("button", { name: "Send" }).click();
  await expect(feedback.getByTestId("feedback-status")).toContainText("Thank you!");
  await expect(feedback.getByRole("button", { name: "Send" })).toHaveCount(0);

  // The quickest check: through the proxy, Gemini reads the cover then asks its Decisions API; the others search in one request.
  await person.getByRole("button", { name: "Scan something else" }).click();
  await person.getByRole("slider", { name: "How thorough?" }).fill("1");
  await person.getByTestId("photo-input").setInputFiles({ name: "cover.png", mimeType: "image/png", buffer: PNG_1PX });
  await expect(report.getByTestId("quick-warning")).toBeVisible();
  // Gemini identifies the cover, then asks its Decisions API (no search); the others search in one request.
  const fastRequests = AI_PROVIDER === "gemini" ? 2 : 1;
  if (AI_PROVIDER === "gemini") await expect(report.getByTestId("quick-warning")).toContainText("Gemini Decision 1");
  else await expect(report.getByRole("link", { name: mockWebSource.title })).toHaveAttribute("href", mockWebSource.url);
  expect(aiRequests).toEqual(Array(3 + fastRequests).fill(AI_PROVIDER));
  expect(providerRequests).toEqual([]);
  expect(personCsp).toEqual([]);

  // Both are in their history, which follows their account; the quick check is labelled.
  await expect(person.getByTestId("share-status")).toContainText("Saved until");
  await person.goto("/history");
  const history = person.getByTestId("history-list");
  await expect(history.getByRole("link", { name: sampleReport.media.title })).toHaveCount(2);
  await expect(history.getByRole("listitem").filter({ hasText: "Quick check" })).toHaveCount(1);
  await expect(person.getByTestId("guest-history-note")).toHaveCount(0);

  // The admin points the second stop at a model that has been retired: its fallback answers instead.
  await admin.getByRole("tab", { name: "Settings" }).click();
  const quickModel = admin.getByLabel("Quick + Web · Identify, search and answer: model");
  const before = await quickModel.inputValue();
  const retired = `${AI_PROVIDER === "anthropic" ? "claude" : AI_PROVIDER === "openai" ? "gpt" : "gemini"}-retired-1`;
  await quickModel.fill(retired);
  await admin.getByRole("button", { name: "Save settings" }).click();
  await expect(admin.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

  await person.goto("/");
  await person.getByRole("slider", { name: "How thorough?" }).fill("2");
  await person.getByLabel("…or search by title").fill("lion witch wardrobe");
  await person.getByRole("button", { name: "Check" }).click();
  await expect(report.getByTestId("quick-answers")).toBeVisible();
  await expect(person.getByTestId("share-status")).toContainText("Saved until");
  // The retired model, then its fallback.
  const extraRequests = 2;
  expect(aiRequests).toEqual(Array(3 + fastRequests + extraRequests).fill(AI_PROVIDER));

  // The admin sees every request on the usage page, and the failing model.
  await admin.getByRole("tab", { name: "Usage & costs" }).click();
  const byPerson = admin.getByTestId("usage-by-person");
  await expect(byPerson.getByRole("row", { name: new RegExp(email) })).toContainText(String(3 + fastRequests + extraRequests));
  await expect(admin.getByTestId("usage-totals")).toBeVisible();
  const health = admin.getByTestId("model-health");
  await expect(health.getByRole("row").filter({ hasText: retired })).toContainText("HTTP 404");
  await expect(health.getByRole("row").filter({ hasText: "Standard Guide · Research and write the guide" }).first()).toBeVisible();

  // Performance: how long the scans took, the included AI's response times, and the feedback.
  await admin.getByRole("tab", { name: "Performance" }).click();
  await expect(admin.getByTestId("scan-times").getByRole("row").filter({ hasText: "3 · Standard Guide · Research and write" })).toBeVisible();
  await expect(admin.getByTestId("scan-times").getByRole("row").filter({ hasText: "1 · Quickest · Quick check" })).toBeVisible();
  await expect(admin.getByTestId("request-times").getByRole("row").filter({ hasText: "Standard Guide · Research and write the guide" }).first()).toBeVisible();
  const item = admin.getByTestId("feedback-list").getByRole("listitem").filter({ hasText: comment });
  await expect(item).toContainText(sampleReport.media.title);
  await expect(item).toContainText("Missed something");
  await expect(item).toContainText("signed in · their own guide");
  await expect(admin.getByTestId("elsewhere").getByRole("link", { name: "Cloud Run" })).toHaveAttribute("href", /console\.cloud\.google\.com\/run\?project=demo-church-media-scan/);
  expect(adminCsp).toEqual([]);

  // Back to the default model, for the other tests.
  await admin.getByRole("tab", { name: "Settings" }).click();
  await quickModel.fill(before);
  await admin.getByRole("button", { name: "Save settings" }).click();
  await expect(admin.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

  // The admin's switch turns the included AI off for everyone.
  const included = admin.getByRole("switch", { name: "Included AI" });
  await expect(included).toBeChecked();
  await included.click();
  await expect(admin.getByTestId("admin-enabled-unsaved")).toBeVisible();
  await admin.getByRole("button", { name: "Save settings" }).click();
  await expect(admin.getByTestId("admin-enabled-unsaved")).toHaveCount(0);
  await person.goto("/");
  // With no way to run the AI, the scan page leads to the settings, which say why.
  await person.getByTestId("get-started").click();
  await expect(person.getByText("The included AI isn't available right now.")).toBeVisible();
  await expect(person.getByLabel("API key", { exact: true })).toBeVisible();
  await included.click();
  await admin.getByRole("button", { name: "Save settings" }).click();
  await expect(admin.getByTestId("admin-enabled-unsaved")).toHaveCount(0);
  await expect(included).toBeChecked();

  // Taking access away again.
  await admin.getByRole("tab", { name: "People" }).click();
  await admin.getByRole("searchbox", { name: "Search people" }).fill(email);
  await admin.getByRole("switch", { name: `Included AI access for ${email}` }).click();
  await expect(admin.getByRole("switch", { name: `Included AI access for ${email}` })).not.toBeChecked();
  await person.goto("/");
  await expect(person.getByTestId("no-access")).toBeVisible();

  await person.context().close();
  await admin.context().close();
});

test("the admin page refuses people who aren't admins", async ({ page }) => {
  await allowEmulators(page);
  await page.goto("/admin");
  const email = `not-admin-${Date.now()}@example.com`;
  await signInWithPopup(page, email, () => page.getByRole("button", { name: "Sign in with Google" }).click());
  await expect(page.getByText(`${email} isn't an admin of this site.`)).toBeVisible();
  await expect(page.getByRole("tab", { name: "People" })).toHaveCount(0);
});

test("guides saved before signing in move into the account", async ({ page }) => {
  await allowEmulators(page);
  // Save a guide as a guest, straight through the API with this browser's guest key.
  await page.goto("/history");
  await expect(page.getByTestId("history-empty")).toBeVisible();
  const status = await page.evaluate(async (report) => {
    const key = "k".repeat(43);
    localStorage.setItem("cms.guestKey.v1", key);
    const res = await fetch("/api/guides", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Guest-Key": key },
      body: JSON.stringify({ payload: { report, model: "gemini-e2e", generatedAt: new Date().toISOString() } }),
    });
    return res.status;
  }, sampleReport);
  expect(status).toBe(201);
  await page.reload();
  await expect(page.getByTestId("history-list")).toContainText(sampleReport.media.title);

  const email = `claim-${Date.now()}@example.com`;
  await signInWithPopup(page, email, () => page.getByRole("button", { name: "Sign in with Google" }).first().click());
  await expect(page.getByRole("button", { name: `Menu, signed in as ${email}` })).toBeVisible();
  await expect(page.getByTestId("guest-history-note")).toHaveCount(0);
  await expect(page.getByTestId("history-list")).toContainText(sampleReport.media.title);

  // Signed out again, this browser's guest list is empty: the guide now belongs to the account.
  await page.getByRole("button", { name: `Menu, signed in as ${email}` }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByTestId("history-empty")).toBeVisible();
});

test("the menu button keeps its size while a saved sign-in is restored", async ({ page }) => {
  await allowEmulators(page);
  await page.goto("/about");
  const email = `steady-${Date.now()}@example.com`;
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await signInWithPopup(page, email, () => page.getByRole("button", { name: "Sign in with Google" }).click());
  const button = page.getByRole("button", { name: `Menu, signed in as ${email}` });
  await expect(button).toBeVisible();

  // Record every size the button takes from its first frame (this also catches the web font swapping
  // in under its text), and slow the Auth emulator so restoring the sign-in takes a while.
  await page.addInitScript(() => {
    const w = window as unknown as { menuWidths: number[] };
    w.menuWidths = [];
    new MutationObserver((_, observer) => {
      const el = document.querySelector(".menu-button");
      if (!el) return;
      observer.disconnect();
      new ResizeObserver(([entry]) => w.menuWidths.push(Math.round(entry!.borderBoxSize[0]!.inlineSize))).observe(el);
    }).observe(document, { childList: true, subtree: true });
  });
  await page.route(`${AUTH_EMULATOR}/**`, async (route) => {
    await new Promise((r) => setTimeout(r, 600));
    await route.fallback();
  });

  for (const path of ["/history", "/about"]) {
    await page.goto(path);
    await expect(button).toBeVisible();
    // Visible from the start: the avatar, not "Menu" followed by the avatar.
    const widths = await page.evaluate(() => (window as unknown as { menuWidths: number[] }).menuWidths);
    expect(widths.length).toBeGreaterThan(0);
    expect(new Set(widths).size).toBe(1);
  }

  // After signing out, a reload shows plain "Menu" again.
  await button.click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Menu", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Menu", exact: true })).toBeVisible();
  await expect(page.locator(".menu-button.with-avatar")).toHaveCount(0);
});

test("signed in, the slider starts where the person last left it, on any device", async ({ browser }) => {
  const email = `slider-${Date.now()}@example.com`;
  const phone = await newPage(browser);
  await phone.goto("/");
  await phone.getByTestId("get-started").click();
  await signInWithPopup(phone, email, () => phone.getByRole("button", { name: "Sign in with Google" }).click());
  await expect(phone.getByRole("button", { name: `Menu, signed in as ${email}` })).toBeVisible();
  const slider = phone.getByRole("slider", { name: "How thorough?" });
  await expect(slider).toHaveValue("3");
  const saved = phone.waitForResponse((r) => r.url().endsWith("/api/prefs") && r.request().postDataJSON()?.level === 2);
  await slider.fill("2");
  expect((await saved).status()).toBe(200);

  // Another browser, with nothing saved locally: signing in brings the slider to the same stop.
  const laptop = await newPage(browser);
  await laptop.goto("/");
  await expect(laptop.getByRole("slider", { name: "How thorough?" })).toHaveValue("3");
  await laptop.getByTestId("get-started").click();
  await signInWithPopup(laptop, email, () => laptop.getByRole("button", { name: "Sign in with Google" }).click());
  await expect(laptop.getByRole("slider", { name: "How thorough?" })).toHaveValue("2");
  // And it stays there on the next visit.
  await laptop.reload();
  await expect(laptop.getByRole("slider", { name: "How thorough?" })).toHaveValue("2");
  await phone.context().close();
  await laptop.context().close();
});
