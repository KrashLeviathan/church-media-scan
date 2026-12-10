import { defineConfig, devices } from "@playwright/test";

// Run via `npm run test:emulators` (or `npm run test:e2e`), which starts the
// Firebase Hosting + Functions emulators that serve the built app on :5002.
export default defineConfig({
  testDir: "e2e",
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: "http://127.0.0.1:5002",
    trace: "off",
  },
  projects: [
    {
      name: "mobile-chromium",
      use: {
        ...devices["Pixel 7"],
        launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
      },
    },
  ],
});
