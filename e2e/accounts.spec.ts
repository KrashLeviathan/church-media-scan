import { expect, test, type Browser, type Page } from "@playwright/test";
import { sampleReport } from "../web/src/lib/testFixtures";

// Sign-in and the included AI, against the Auth + Firestore emulators. The AI proxy forwards to
// scripts/mock-ai.mjs (see scripts/test-with-emulators.mjs), so no provider is called.

const ADMIN = "admin@example.com"; // ADMIN_EMAILS in functions/.env.demo-church-media-scan
const AUTH_EMULATOR = "http://127.0.0.1:9099";
const PROVIDER_HOSTS = ["api.anthropic.com", "api.openai.com", "generativelanguage.googleapis.com"];

const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

/**
 * The production CSP (served by the Hosting emulator) only allows Google's real sign-in hosts.
 * Add the local Auth emulator to it, and nothing else, so the rest of the policy is still tested.
 */
async function allowAuthEmulator(page: Page) {
  await page.route(
    (url) => url.origin === "http://127.0.0.1:5002",
    async (route) => {
      if (route.request().resourceType() !== "document") return route.fallback();
      const res = await route.fetch();
      const headers = res.headers();
      headers["content-security-policy"] = (headers["content-security-policy"] ?? "")
        .replace("connect-src 'self'", `connect-src 'self' ${AUTH_EMULATOR}`)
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
  await allowAuthEmulator(page);
  return page;
}

test("a signed-in person without access is told to ask an admin, and can still bring their own key", async ({ page }) => {
  const csp = watchCsp(page);
  await allowAuthEmulator(page);
  await page.goto("/");
  const email = `no-access-${Date.now()}@example.com`;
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

test("an admin gives someone access; they scan with the included AI; the admin sees the usage", async ({ browser }) => {
  test.setTimeout(90_000);
  const email = `person-${Date.now()}@example.com`;

  // The person signs in first, so they appear in the admin's list.
  const person = await newPage(browser);
  await person.goto("/");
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
  person.on("request", (r) => {
    const url = new URL(r.url());
    if (PROVIDER_HOSTS.includes(url.hostname)) providerRequests.push(r.url());
    if (url.pathname.startsWith("/api/ai/") && r.method() === "POST") aiRequests.push(url.pathname);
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
  await expect(person.getByTestId("report").getByRole("heading", { level: 1 })).toHaveText(sampleReport.media.title);
  // Identify, research and write-up, all through our proxy; nothing goes to a provider from the browser.
  expect(aiRequests).toHaveLength(3);
  expect(aiRequests.every((p) => p.startsWith("/api/ai/gemini/"))).toBe(true);
  expect(providerRequests).toEqual([]);

  // The guide is in their history, which follows their account.
  await expect(person.getByTestId("share-status")).toContainText("Saved until");
  await person.goto("/history");
  await expect(person.getByTestId("history-list").getByRole("link", { name: sampleReport.media.title })).toBeVisible();
  await expect(person.getByTestId("guest-history-note")).toHaveCount(0);

  // The admin sees the three requests on the usage page.
  await admin.getByRole("tab", { name: "Usage & costs" }).click();
  const byPerson = admin.getByTestId("usage-by-person");
  await expect(byPerson.getByRole("row", { name: new RegExp(email) })).toContainText("3");
  await expect(admin.getByTestId("usage-totals")).toBeVisible();
  expect(adminCsp).toEqual([]);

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
  await allowAuthEmulator(page);
  await page.goto("/admin");
  const email = `not-admin-${Date.now()}@example.com`;
  await signInWithPopup(page, email, () => page.getByRole("button", { name: "Sign in with Google" }).click());
  await expect(page.getByText(`${email} isn't an admin of this site.`)).toBeVisible();
  await expect(page.getByRole("tab", { name: "People" })).toHaveCount(0);
});

test("guides saved before signing in move into the account", async ({ page }) => {
  await allowAuthEmulator(page);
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
