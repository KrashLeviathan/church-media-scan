import { test, type Browser, type Page } from "@playwright/test";

// Helpers for the e2e tests that sign in (Auth emulator) or use the included AI (Functions emulator).

export const ADMIN = "admin@example.com"; // ADMIN_EMAILS in functions/.env.demo-church-media-scan
export const AUTH_EMULATOR = "http://127.0.0.1:9099";
/** The Functions emulator: the app calls the `ai` function here directly, as it does in production. */
export const FUNCTIONS_EMULATOR = "http://127.0.0.1:5001";
/** An included-AI request, through the Hosting rewrite or straight to the function; group 1 is the provider. */
export const AI_PATH = /^(?:\/api\/ai|\/[\w-]+\/us-central1\/ai)\/(\w+)\//;

export const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

/**
 * The production CSP (served by the Hosting emulator) only allows Google's real sign-in hosts and the
 * real `ai` function. Add the local Auth and Functions emulators to it, and nothing else, so the rest
 * of the policy is still tested.
 */
export async function allowEmulators(page: Page) {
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

export function watchCsp(page: Page) {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error" && /Content Security Policy/i.test(msg.text())) errors.push(msg.text());
  });
  return errors;
}

/** Completes the Auth emulator's stand-in for Google's account chooser. */
export async function signInWithPopup(page: Page, email: string, start: () => Promise<void>) {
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

export async function newPage(browser: Browser) {
  const context = await browser.newContext({ ...test.info().project.use });
  const page = await context.newPage();
  await allowEmulators(page);
  return page;
}
