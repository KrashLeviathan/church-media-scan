import type { FullConfig } from "@playwright/test";

const FUNCTIONS = "http://127.0.0.1:5001/demo-church-media-scan/us-central1";

/**
 * Warms the Functions emulator before the tests start. It runs one request at a time per worker
 * process, and a request that finds every process busy starts a new one, which takes several seconds
 * to load the code. Tests that start together would each pay that on their first call (saving a
 * guide, say), using up most of an assertion's 5 s wait. Sending as many requests at once as there
 * are Playwright workers starts that many processes up front, and the emulator reuses them.
 */
export default async function warmFunctions(config: FullConfig) {
  const requests = ["api/session", "lookup", "ai"].flatMap((fn) =>
    Array.from({ length: config.workers }, () => fetch(`${FUNCTIONS}/${fn}`).then((r) => r.arrayBuffer(), () => undefined)),
  );
  await Promise.all(requests);
}
