import { expect, test, type Browser, type Page } from "@playwright/test";
import { mockWebSource, sampleFollowUpAnswer, sampleIdentification, sampleReport } from "../web/src/lib/testFixtures";
import { ADMIN, AI_PATH, allowEmulators, AUTH_EMULATOR, newPage, PNG_1PX, signInWithPopup, watchCsp } from "./support";

// Sign-in and the included AI, against the Auth + Firestore emulators. The AI proxy forwards to
// scripts/mock-ai.mjs (see scripts/test-with-emulators.mjs), so no provider is called. That script
// runs the @included-ai test once per provider and says which in E2E_AI_PROVIDER.

const AI_PROVIDER = process.env.E2E_AI_PROVIDER || "gemini";
const PROVIDER_HOSTS = ["api.anthropic.com", "api.openai.com", "generativelanguage.googleapis.com"];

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
  await expect(history.getByRole("listitem").filter({ hasText: "Quickest" })).toHaveCount(1);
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

/** Saves the admin page's settings and waits for the confirmation. */
async function saveSettings(admin: Page) {
  await admin.getByRole("button", { name: "Save settings" }).click();
  await expect(admin.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
}

async function setFollowUpScope(admin: Page, scope: "Off" | "Admins only" | "Canary" | "Everyone") {
  await admin.getByRole("tab", { name: "Settings" }).click();
  await admin.getByRole("group", { name: "Who gets follow-up questions" }).getByRole("button", { name: scope, exact: true }).click();
  await saveSettings(admin);
}

async function signInAdmin(browser: Browser) {
  const admin = await newPage(browser);
  await admin.goto("/admin");
  await signInWithPopup(admin, ADMIN, () => admin.getByRole("button", { name: "Sign in with Google" }).click());
  await expect(admin.getByRole("heading", { name: "People" })).toBeVisible();
  return admin;
}

// These change the follow-up flag for everyone, so they stay in this file, which runs one test at a
// time, with the other test that changes settings. Each puts the flag back to Off.
test(`follow-up questions: the admin rolls them out to canary testers, who ask within the per-guide limit (${AI_PROVIDER})`, { tag: "@included-ai" }, async ({ browser }) => {
  test.setTimeout(90_000);
  const email = `canary-${Date.now()}@example.com`;
  const person = await newPage(browser);
  await person.goto("/");
  await person.getByTestId("get-started").click();
  await signInWithPopup(person, email, () => person.getByRole("button", { name: "Sign in with Google" }).click());
  await expect(person.getByTestId("no-access")).toBeVisible();

  // The admin gives them the included AI, and turns follow-ups on for admins only, two per guide.
  const admin = await signInAdmin(browser);
  await admin.getByRole("searchbox", { name: "Search people" }).fill(email);
  await admin.getByRole("switch", { name: `Included AI access for ${email}` }).click();
  await expect(admin.getByRole("switch", { name: `Included AI access for ${email}` })).toBeChecked();
  await admin.getByRole("tab", { name: "Settings" }).click();
  const feature = admin.getByTestId("admin-feature-followUps");
  await feature.getByLabel("Questions per guide").fill("2");
  await feature.getByRole("button", { name: "Admins only", exact: true }).click();
  await expect(admin.getByTestId("admin-feature-followUps-summary")).toContainText("Save to apply.");
  await saveSettings(admin);
  await expect(admin.getByTestId("admin-feature-followUps-summary")).not.toContainText("Save to apply.");

  // Not an admin: no card under the guide.
  const ai: { task?: string; guide?: string }[] = [];
  person.on("request", (r) => {
    if (AI_PATH.test(new URL(r.url()).pathname) && r.method() === "POST") {
      ai.push({ task: r.headers()["x-cms-task"], guide: r.headers()["x-cms-guide"] });
    }
  });
  await person.reload();
  await person.getByRole("button", { name: `Menu, signed in as ${email}` }).click();
  await person.getByRole("button", { name: "AI settings" }).click();
  await expect(person.getByRole("radio", { name: /Included AI/ })).toBeChecked();
  await person.getByRole("button", { name: "Done" }).click();
  await person.getByTestId("photo-input").setInputFiles({ name: "cover.png", mimeType: "image/png", buffer: PNG_1PX });
  await person.getByRole("button", { name: "Review it" }).click();
  const report = person.getByTestId("report");
  await expect(report.getByRole("heading", { level: 1 })).toHaveText(sampleReport.media.title);
  await expect(person.getByTestId("share-status")).toContainText("Saved until");
  await expect(person.getByTestId("follow-ups")).toHaveCount(0);

  // Canary testers: still not them, until the admin makes them one.
  await setFollowUpScope(admin, "Canary");
  await person.reload();
  await expect(report.getByRole("heading", { level: 1 })).toHaveText(sampleReport.media.title);
  await expect(person.getByTestId("follow-ups")).toHaveCount(0);

  await admin.getByRole("tab", { name: "People" }).click();
  await admin.getByRole("searchbox", { name: "Search people" }).fill(email);
  const canary = admin.getByRole("switch", { name: `Canary tester: ${email}` });
  await expect(canary).not.toBeChecked();
  await canary.click();
  await expect(canary).toBeChecked();
  await admin.getByRole("button", { name: /^Canary \(\d+\)$/ }).click();
  await expect(admin.getByRole("switch", { name: `Canary tester: ${email}` })).toBeVisible();

  await person.reload();
  const card = person.getByTestId("follow-ups");
  await expect(card).toBeVisible();
  // Between "Talk about it" and the other reviews.
  const order = await report.getByRole("heading", { level: 2 }).allTextContents();
  expect(order.indexOf("Ask a follow-up")).toBe(order.indexOf("Talk about it") + 1);
  expect(order.indexOf("Check other reviews")).toBe(order.indexOf("Ask a follow-up") + 1);

  ai.length = 0;
  await card.getByLabel("Your question").fill("How scary is the battle?");
  await card.getByRole("button", { name: "Ask" }).click();
  await expect(card.getByTestId("follow-up-answer")).toHaveCount(1);
  await expect(card.getByTestId("follow-up-answer")).toContainText(sampleFollowUpAnswer);
  await expect(card.getByRole("link", { name: new RegExp(mockWebSource.title) })).toHaveAttribute("href", mockWebSource.url);
  await expect(card.getByTestId("follow-up-left")).toHaveText("1 question left for this guide.");
  // One request through the proxy, tagged with the task and an opaque key for this guide.
  expect(ai).toEqual([{ task: "followup.answer", guide: expect.stringMatching(/^g-[0-9a-z]+$/) }]);

  // The second uses the last one; the box closes.
  await card.getByLabel("Your question").fill("Is there bad language?");
  await card.getByLabel("Your question").press("Enter");
  await expect(card.getByTestId("follow-up-answer")).toHaveCount(2);
  await expect(card.getByTestId("follow-up-closed")).toContainText("most follow-up questions the included AI allows for this guide (2)");
  await expect(card.getByLabel("Your question")).toHaveCount(0);
  expect(new Set(ai.map((a) => a.guide)).size).toBe(1);

  // The thread stays for this tab. Asking again after a reload is refused by the proxy.
  await person.reload();
  await expect(card.getByTestId("follow-up-answer")).toHaveCount(2);
  await card.getByLabel("Your question").fill("One more?");
  await card.getByRole("button", { name: "Ask" }).click();
  await expect(card.getByTestId("follow-up-closed")).toContainText("most follow-up questions the included AI allows for this guide (2)");
  await expect(card.getByTestId("follow-up-error")).toHaveCount(0);
  await expect(card.getByTestId("follow-up-answer")).toHaveCount(2);

  // The admin sees the follow-ups in the model health table.
  await admin.getByRole("tab", { name: "Usage & costs" }).click();
  await expect(admin.getByTestId("model-health").getByRole("row").filter({ hasText: "Follow-up questions · Search and answer" }).first()).toBeVisible();

  // Back to off, with the default limits, for the other tests.
  await admin.getByRole("tab", { name: "Settings" }).click();
  await feature.getByRole("button", { name: "Restore default follow-up limits" }).click();
  await expect(feature.getByLabel("Questions per guide")).toHaveValue("10");
  await setFollowUpScope(admin, "Off");
  await person.reload();
  await expect(report.getByRole("heading", { level: 1 })).toHaveText(sampleReport.media.title);
  await expect(person.getByTestId("follow-ups")).toHaveCount(0);

  await person.context().close();
  await admin.context().close();
});

const GEMINI_KEY = "AIza-e2e-follow-up-key";
const GEMINI_CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, OPTIONS", "content-type": "application/json" };

/** A signed-out visitor with their own Gemini key, faked at the network layer, who scans a cover. */
async function guestScan(browser: Browser) {
  const page = await newPage(browser);
  const calls: string[] = [];
  const leaks: string[] = [];
  await page.route("https://covers.openlibrary.org/**", (route) => route.abort());
  await page.route("https://generativelanguage.googleapis.com/**", async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: GEMINI_CORS });
    if (req.method() === "GET") {
      return route.fulfill({ status: 200, headers: GEMINI_CORS, body: JSON.stringify({ models: [{ name: "models/gemini-e2e", supportedGenerationMethods: ["generateContent"] }] }) });
    }
    const body = req.postData() ?? "";
    const kind = body.includes("follow-up questions") ? "followup" : body.includes("You research the content") ? "research" : body.includes("You identify") ? "identification" : "report";
    calls.push(kind);
    const text =
      kind === "followup"
        ? JSON.stringify({ onTopic: true, answer: sampleFollowUpAnswer })
        : kind === "research"
          ? "Research notes: Plugged In says ..."
          : JSON.stringify(kind === "identification" ? sampleIdentification : sampleReport);
    const grounding = kind === "followup" ? { groundingMetadata: { webSearchQueries: ["q"], groundingChunks: [{ web: { uri: mockWebSource.url, title: mockWebSource.title } }] } } : {};
    return route.fulfill({ status: 200, headers: GEMINI_CORS, body: JSON.stringify({ candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP", ...grounding }] }) });
  });
  page.on("request", (r) => {
    if (new URL(r.url()).hostname !== "127.0.0.1") return;
    if ([r.url(), JSON.stringify(r.headers()), r.postData() ?? ""].join("\n").includes(GEMINI_KEY)) leaks.push(r.url());
  });
  await page.goto("/");
  await page.getByTestId("get-started").click();
  await page.getByLabel("Provider", { exact: true }).selectOption({ label: "Google (Gemini)" });
  await page.getByLabel("API key", { exact: true }).fill(GEMINI_KEY);
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByTestId("photo-input").setInputFiles({ name: "cover.png", mimeType: "image/png", buffer: PNG_1PX });
  await page.getByRole("button", { name: "Review it" }).click();
  await expect(page.getByTestId("report").getByRole("heading", { level: 1 })).toHaveText(sampleReport.media.title);
  return { page, calls, leaks };
}

test("follow-up questions: rolled out to everyone, a signed-out visitor asks with their own key", async ({ browser }) => {
  test.setTimeout(90_000);
  const admin = await signInAdmin(browser);
  await setFollowUpScope(admin, "Canary");

  // Canary testers sign in, so a visitor who hasn't doesn't get it.
  const first = await guestScan(browser);
  await expect(first.page.getByTestId("follow-ups")).toHaveCount(0);
  await first.page.context().close();

  await setFollowUpScope(admin, "Everyone");
  // A new visitor (the flag is cached for a minute in the browser).
  const { page, calls, leaks } = await guestScan(browser);
  const card = page.getByTestId("follow-ups");
  await expect(card).toBeVisible();
  // No limit with their own key, so no count.
  await card.getByRole("group", { name: "Suggested questions" }).getByRole("button").first().click();
  await expect(card.getByTestId("follow-up-answer")).toContainText(sampleFollowUpAnswer);
  await expect(card.getByRole("link", { name: new RegExp(mockWebSource.title) })).toHaveAttribute("href", mockWebSource.url);
  await expect(card.getByTestId("follow-up-left")).toHaveCount(0);
  // Straight to Gemini; the key never reaches our servers.
  expect(calls.at(-1)).toBe("followup");
  expect(leaks).toEqual([]);

  await setFollowUpScope(admin, "Off");
  await page.context().close();
  await admin.context().close();
});

async function setBackgroundScope(admin: Page, scope: "Off" | "Admins only" | "Canary" | "Everyone") {
  await admin.getByRole("tab", { name: "Settings" }).click();
  await admin.getByRole("group", { name: "Who gets background scans" }).getByRole("button", { name: scope, exact: true }).click();
  await saveSettings(admin);
}

/** Waits for the signed-in session, so a scan uses the included AI (AI settings show it chosen). */
async function includedReady(page: Page) {
  await page.getByRole("button", { name: /^Menu, signed in as / }).click();
  await page.getByRole("button", { name: "AI settings" }).click();
  await expect(page.getByRole("radio", { name: /Included AI/ })).toBeChecked();
  await page.getByRole("button", { name: "Done" }).click();
}

/** Puts a photo in and corrects the title on the Confirm step, which the mock AI reads for slow steps. */
async function confirmTitle(page: Page, title: string) {
  await page.getByTestId("photo-input").setInputFiles({ name: "cover.png", mimeType: "image/png", buffer: PNG_1PX });
  await expect(page.getByRole("heading", { name: "Is this right?" })).toBeVisible();
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page.getByRole("button", { name: "Review it" }).click();
}

// Changes the background-scan flag for canary testers, so it stays in this file (one test at a time),
// and puts it back to Off.
test(`background scans: they run on the server, can be left, cancelled until half done, and turn up in History (${AI_PROVIDER})`, { tag: "@included-ai" }, async ({ browser }) => {
  test.setTimeout(150_000);
  const email = `background-${Date.now()}@example.com`;
  const person = await newPage(browser);
  await person.goto("/");
  await person.getByTestId("get-started").click();
  await signInWithPopup(person, email, () => person.getByRole("button", { name: "Sign in with Google" }).click());
  await expect(person.getByTestId("no-access")).toBeVisible();

  const admin = await signInAdmin(browser);
  await admin.getByRole("searchbox", { name: "Search people" }).fill(email);
  await admin.getByRole("switch", { name: `Included AI access for ${email}` }).click();
  await expect(admin.getByRole("switch", { name: `Included AI access for ${email}` })).toBeChecked();
  await admin.getByRole("switch", { name: `Canary tester: ${email}` }).click();
  await expect(admin.getByRole("switch", { name: `Canary tester: ${email}` })).toBeChecked();
  await setBackgroundScope(admin, "Canary");

  try {
    // What the page itself sends to the AI (by task), and what it sends to start a scan.
    const tasks: string[] = [];
    const started: string[] = [];
    person.on("request", (r) => {
      const path = new URL(r.url()).pathname;
      if (AI_PATH.test(path) && r.method() === "POST") tasks.push(r.headers()["x-cms-task"] ?? "?");
      if (path === "/api/scans" && r.method() === "POST") started.push(r.postData() ?? "");
    });
    await person.reload();
    await includedReady(person);
    const busy = person.locator(".busy");
    const cancel = busy.getByRole("button", { name: "Cancel" });

    // A full guide: the page identifies the cover, the server does the rest. It can be cancelled while
    // it researches, which goes back to the Confirm step as it was sent.
    await confirmTitle(person, "Slowpoke Returns");
    await expect(busy).toContainText("You can leave this page. It'll be in your History when it's ready.");
    await expect(busy.locator(".busy-status")).toHaveText("Searching reviews");
    expect(tasks).toEqual(["full3.identify"]);
    expect(started).toHaveLength(1);
    expect(JSON.parse(started[0]!)).toMatchObject({ level: 3, identification: { title: "Slowpoke Returns" } });
    await expect(cancel).toBeEnabled();
    await cancel.click();
    await expect(person.getByRole("heading", { name: "Is this right?" })).toBeVisible();
    await expect(person.getByLabel("Title", { exact: true })).toHaveValue("Slowpoke Returns");

    // Again, and this time leave: History shows it running, then its guide, tagged New, with a badge.
    await person.getByRole("button", { name: "Review it" }).click();
    await expect(busy.locator(".busy-status")).toHaveText("Searching reviews");
    await person.goto("/history");
    const running = person.getByTestId("scan-row");
    await expect(running).toHaveCount(1);
    await expect(running).toContainText("Slowpoke Returns");
    await expect(running.getByRole("link", { name: "Slowpoke Returns" })).toHaveAttribute("href", /^\/\?scan=[\w-]{16}$/);
    await expect(running).toHaveCount(0, { timeout: 30_000 });
    const history = person.getByTestId("history-list");
    // The cancelled scan made no guide.
    await expect(history.getByRole("listitem")).toHaveCount(1);
    await expect(history.getByTestId("history-new")).toHaveCount(1);
    await expect(person.getByTestId("menu-dot")).toBeVisible();
    await person.getByRole("button", { name: `Menu, signed in as ${email}, 1 new in History` }).click();
    await expect(person.locator(".menu-panel").getByRole("link", { name: /History/ }).getByTestId("new-count")).toHaveText("1 new");
    await person.keyboard.press("Escape");

    // Opening it clears the badge.
    const kept = person.waitForResponse((r) => /^\/api\/guides\/[\w-]+\/keep$/.test(new URL(r.url()).pathname));
    await history.getByRole("link", { name: sampleReport.media.title }).click();
    await expect(person.getByTestId("report").getByRole("heading", { level: 1 })).toHaveText(sampleReport.media.title);
    await kept;
    await expect(person.getByTestId("menu-dot")).toHaveCount(0);
    await person.goto("/history");
    await expect(history.getByRole("listitem")).toHaveCount(1);
    await expect(history.getByTestId("history-new")).toHaveCount(0);
    await expect(person.getByTestId("menu-dot")).toHaveCount(0);

    // Once it's writing, it can't be cancelled; a reload follows it to the end.
    await person.goto("/");
    await includedReady(person);
    await confirmTitle(person, "Sloth Story");
    await expect(busy.locator(".busy-status")).toHaveText("Writing the guide", { timeout: 15_000 });
    await expect(cancel).toBeDisabled();
    await expect(busy).toContainText("Almost done—it'll be ready in a moment.");
    // (Without the scan in this history entry, a reload would show the Confirm step.)
    await person.reload();
    const report = person.getByTestId("report");
    await expect(report.getByRole("heading", { level: 1 })).toHaveText(sampleReport.media.title, { timeout: 20_000 });
    await expect(person).toHaveURL(/\/r\/[\w-]{16}$/);
    await expect(person.getByTestId("share-status")).toContainText("Saved until");
    // Seen here, so it isn't new in History.
    await expect(person.getByTestId("menu-dot")).toHaveCount(0);

    // A quick check with a photo: the page reads the cover and sends only what it found.
    tasks.length = 0;
    started.length = 0;
    await person.getByRole("button", { name: "Scan something else" }).click();
    await person.getByRole("slider", { name: "How thorough?" }).fill("2");
    await person.getByTestId("photo-input").setInputFiles({ name: "cover.png", mimeType: "image/png", buffer: PNG_1PX });
    await expect(report.getByTestId("quick-answers")).toBeVisible({ timeout: 20_000 });
    expect(tasks).toEqual(["quick2.identify"]);
    expect(started).toHaveLength(1);
    expect(JSON.parse(started[0]!)).toEqual({ level: 2, identification: expect.objectContaining({ title: sampleIdentification.title }) });
    expect(started[0]).not.toContain("base64");

    await person.goto("/history");
    await expect(history.getByRole("listitem")).toHaveCount(3);
    await expect(person.getByTestId("scan-row")).toHaveCount(0);
  } finally {
    await setBackgroundScope(admin, "Off");
    await person.context().close();
    await admin.context().close();
  }
});
