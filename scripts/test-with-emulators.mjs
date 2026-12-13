// Runs the integration and end-to-end suites against the local Firebase emulators (Functions,
// Hosting, Auth and Firestore) using a demo project, so no real Firebase project, credentials,
// AI keys or network access are needed.
//
// It builds the app first. As in production, the web app calls the `ai` function at its own URL
// (cross-origin, with CORS), not through the Hosting rewrite, so the e2e tests cover that path.
//
// The included AI uses one provider per emulator run (MANAGED_AI_PROVIDER), so the whole suite runs
// with the default, Gemini, and then the included-AI scan (tagged @included-ai) runs again with
// each other provider. Set E2E_AI_PROVIDERS (e.g. "anthropic") to choose those, or "" for none.
import { spawn } from "node:child_process";
import { startMockAi, MOCK_AI_KEY } from "./mock-ai.mjs";
import { startMockCatalog } from "./mock-catalog.mjs";

const PROJECT = "demo-church-media-scan";
const AI_FUNCTION_URL = `http://127.0.0.1:5001/${PROJECT}/us-central1/ai`;
const DEFAULT_PROVIDER = "gemini";

const suites = process.argv.slice(2);
const runIntegration = suites.length === 0 || suites.includes("integration");
const runE2e = suites.length === 0 || suites.includes("e2e");
const otherProviders = (process.env.E2E_AI_PROVIDERS ?? "anthropic,openai").split(",").map((p) => p.trim()).filter(Boolean);

function run(command, args, env = {}) {
  const child = spawn(command, args, { stdio: "inherit", env: { ...process.env, ...env } });
  return new Promise((resolve) => child.on("exit", (c) => resolve(c ?? 1)));
}

const built = await run("npm", ["run", "build"], { VITE_AI_PROXY_URL: process.env.VITE_AI_PROXY_URL ?? AI_FUNCTION_URL });
if (built !== 0) process.exit(built);

const runs = [];
const commands = [];
if (runIntegration) commands.push("npm --prefix functions run test:integration");
if (runE2e) commands.push("npx playwright test");
runs.push({ provider: DEFAULT_PROVIDER, command: commands.join(" && ") });
if (runE2e) {
  for (const provider of otherProviders) {
    if (provider !== DEFAULT_PROVIDER) runs.push({ provider, command: "npx playwright test e2e/accounts.spec.ts --grep @included-ai" });
  }
}

const mock = await startMockCatalog();
console.log(`[test] mock catalog at ${mock.url}`);
const ai = await startMockAi();
console.log(`[test] mock AI providers at ${ai.url}`);

let code = 0;
for (const { provider, command } of runs) {
  console.log(`[test] included AI uses ${provider}: ${command}`);
  code = await run(
    "npx",
    ["firebase", "emulators:exec", "--project", PROJECT, "--only", "functions,hosting,auth,firestore", command],
    {
      OPEN_LIBRARY_BASE_URL: mock.url,
      GOOGLE_BOOKS_BASE_URL: mock.url,
      // The included-AI proxy forwards to the mock providers with this key.
      AI_UPSTREAM_BASE_URL: ai.url,
      MANAGED_AI_API_KEY: MOCK_AI_KEY,
      MANAGED_AI_PROVIDER: provider,
      // Tells the e2e tests which provider to expect.
      E2E_AI_PROVIDER: provider,
      FIREBASE_CLI_DISABLE_UPDATE_CHECK: "true",
    },
  );
  if (code !== 0) break;
}

await mock.close();
await ai.close();
process.exit(code);
