import { expect, test } from "@playwright/test";

// The site header and its menu: one "Menu" button on phones, page links in a row on wide screens.

test("on a phone, the menu is a keyboard-friendly disclosure with every page, settings and the theme", async ({ page }) => {
  await page.goto("/history");
  const button = page.getByRole("button", { name: "Menu", exact: true });
  await expect(button).toHaveAttribute("aria-expanded", "false");
  // The page links live in the menu on a phone.
  await expect(page.getByRole("navigation", { name: "Main" })).toHaveCount(0);

  // The first Tab reaches the skip link, which jumps past the header.
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to content" });
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("main")).toBeFocused();

  await button.focus();
  await page.keyboard.press("Enter");
  await expect(button).toHaveAttribute("aria-expanded", "true");
  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(nav.getByRole("link", { name: "History" })).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("link", { name: "Scan" })).not.toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("link", { name: "AI settings" })).toHaveAttribute("href", "/?settings");

  // Escape closes it and puts focus back on the button.
  await page.keyboard.press("Tab");
  await expect(nav.getByRole("link", { name: "Scan" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await expect(button).toBeFocused();
  await expect(nav).toHaveCount(0);

  // The theme is a radio group; arrow keys move between the choices.
  await button.click();
  const appearance = page.getByRole("group", { name: "Appearance" });
  await appearance.getByRole("radio", { name: "Dark" }).check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.keyboard.press("ArrowLeft");
  await expect(appearance.getByRole("radio", { name: "Light" })).toBeChecked();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

  // A tap outside closes it; nothing overflows the phone's width.
  await page.mouse.click(10, 600);
  await expect(button).toHaveAttribute("aria-expanded", "false");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  // The AI settings link opens settings on the scan page.
  await button.click();
  await page.getByRole("link", { name: "AI settings" }).click();
  await expect(page.getByLabel("API key", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
});

test("on a wide screen, the pages are links in the header and the menu holds the account and theme", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/about");
  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(nav.getByRole("link")).toHaveText(["Scan", "History", "About"]);
  await expect(nav.getByRole("link", { name: "About" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("link", { name: "AI settings" })).toBeVisible();

  // The header is opaque: nothing behind it shows through.
  const bar = await page.locator("header").evaluate((h) => getComputedStyle(h, "::before").backgroundColor);
  expect(bar).toMatch(/^rgb\(/);

  await page.goto("/?settings");
  const settings = page.getByRole("button", { name: "AI settings" });
  await expect(settings).toHaveAttribute("aria-expanded", "true");
  await settings.click();
  await expect(settings).toHaveAttribute("aria-expanded", "false");

  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await expect(page.getByRole("region", { name: "Account" }).getByRole("button", { name: "Sign in with Google" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Appearance" })).toBeVisible();
  // Tabbing out of the menu closes it.
  await page.getByRole("radio", { name: "Auto" }).focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Menu", exact: true })).toHaveAttribute("aria-expanded", "false");
});
