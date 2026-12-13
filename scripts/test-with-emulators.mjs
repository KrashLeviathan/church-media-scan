// Runs the integration and end-to-end suites against the local Firebase emulators (Functions,
// Hosting, Auth and Firestore) using a demo project, so no real Firebase project, credentials,
// AI keys or network access are needed.
import { spawn } from "node:child_process";
import { startMockAi, MOCK_AI_KEY } from "./mock-ai.mjs";
import { startMockCatalog } from "./mock-catalog.mjs";

const suites = process.argv.slice(2);
const runIntegration = suites.length === 0 || suites.includes("integration");
const runE2e = suites.length === 0 || suites.includes("e2e");

const commands = [];
if (runIntegration) commands.push("npm --prefix functions run test:integration");
if (runE2e) commands.push("npx playwright test");

const mock = await startMockCatalog();
console.log(`[test] mock catalog at ${mock.url}`);
const ai = await startMockAi();
console.log(`[test] mock AI providers at ${ai.url}`);

const child = spawn(
  "npx",
  ["firebase", "emulators:exec", "--project", "demo-church-media-scan", "--only", "functions,hosting,auth,firestore", commands.join(" && ")],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      OPEN_LIBRARY_BASE_URL: mock.url,
      GOOGLE_BOOKS_BASE_URL: mock.url,
      // The included-AI proxy forwards to the mock providers with this key.
      AI_UPSTREAM_BASE_URL: ai.url,
      MANAGED_AI_API_KEY: MOCK_AI_KEY,
      FIREBASE_CLI_DISABLE_UPDATE_CHECK: "true",
    },
  },
);

const code = await new Promise((resolve) => child.on("exit", (c) => resolve(c ?? 1)));
await mock.close();
await ai.close();
process.exit(code);
