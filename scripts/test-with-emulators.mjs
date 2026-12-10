// Runs the integration and end-to-end suites against the local Firebase
// emulators (Functions + Hosting) using a demo project, so no real Firebase
// project, credentials or network access are needed.
import { spawn } from "node:child_process";
import { startMockCatalog } from "./mock-catalog.mjs";

const suites = process.argv.slice(2);
const runIntegration = suites.length === 0 || suites.includes("integration");
const runE2e = suites.length === 0 || suites.includes("e2e");

const commands = [];
if (runIntegration) commands.push("npm run test:integration -w functions");
if (runE2e) commands.push("npx playwright test");

const mock = await startMockCatalog();
console.log(`[test] mock catalog at ${mock.url}`);

const child = spawn(
  "npx",
  ["firebase", "emulators:exec", "--project", "demo-church-media-scan", "--only", "functions,hosting", commands.join(" && ")],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      OPEN_LIBRARY_BASE_URL: mock.url,
      GOOGLE_BOOKS_BASE_URL: mock.url,
      FIREBASE_CLI_DISABLE_UPDATE_CHECK: "true",
    },
  },
);

const code = await new Promise((resolve) => child.on("exit", (c) => resolve(c ?? 1)));
await mock.close();
process.exit(code);
