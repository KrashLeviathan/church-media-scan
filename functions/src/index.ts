import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { defineSecret } from "firebase-functions/params";
import { setGlobalOptions } from "firebase-functions/v2";
import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { onRequest, type Request } from "firebase-functions/v2/https";
import { handleAiProxy } from "./aiProxy.js";
import { handleApi } from "./api.js";
import { loadConfig } from "./config.js";
import { FirestoreStore } from "./firestoreStore.js";
import type { HttpRequest, HttpResult } from "./http.js";
import { handleLookup } from "./lookup.js";
import { runScan } from "./scanWorker.js";

// Small limits keep the public endpoints cheap to run and hard to abuse.
// For production, consider enabling Firebase App Check as well (see README).
setGlobalOptions({ region: "us-central1", maxInstances: 5, memory: "256MiB", timeoutSeconds: 15 });

const emulator = process.env.FUNCTIONS_EMULATOR === "true";

/**
 * The included AI key, in Secret Manager. Terraform creates the secret with a "not-set" placeholder
 * so deploys work before you add a real key (see docs/DEPLOYMENT.md). In the emulator it is read from
 * the environment instead (functions/.env.local or the test runner), so no Secret Manager is needed.
 */
const managedAiKey = defineSecret("MANAGED_AI_API_KEY");
const PLACEHOLDER = "not-set";

/**
 * The runtime identity of `ai`, the only function that may read the key (infra/terraform/accounts.tf).
 * Spelled out in full because `firebase deploy` compares it with the secret's IAM members as
 * written: the "app-fn@" shorthand would never match, so every deploy would try to grant the secret
 * to an invalid member.
 */
const project = process.env.GCLOUD_PROJECT;
const aiAccount = project ? `app-fn@${project}.iam.gserviceaccount.com` : "app-fn@";
const secrets = emulator ? [] : [managedAiKey];

/** The key, or undefined while it's the placeholder or MANAGED_AI_ENABLED is off. */
function readKey(enabled: boolean): string | undefined {
  if (!enabled) return undefined;
  const value = (emulator ? process.env.MANAGED_AI_API_KEY : managedAiKey.value())?.trim();
  return value && value !== PLACEHOLDER ? value : undefined;
}

let app: ReturnType<typeof initializeApp> | undefined;
function deps() {
  app ??= initializeApp();
  const auth = getAuth(app);
  return {
    config: loadConfig(),
    store: new FirestoreStore(getFirestore(app)),
    verify: (token: string) => auth.verifyIdToken(token),
  };
}

function toHttpRequest(req: Request): HttpRequest {
  const headers: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
  const q = req.originalUrl.indexOf("?");
  return { method: req.method, path: req.path, query: q >= 0 ? req.originalUrl.slice(q + 1) : "", headers, rawBody: req.rawBody };
}

function send(res: { status(code: number): { set(h: Record<string, string>): { send(body: string): unknown } } }, result: HttpResult) {
  res.status(result.status).set(result.headers).send(result.body);
}

// Runs as a dedicated service account with no IAM roles (created by infra/terraform/iam.tf).
// The trailing "@" makes the Firebase CLI append "<project>.iam.gserviceaccount.com".
export const lookup = onRequest({ cors: false, invoker: "public", serviceAccount: "lookup-fn@" }, async (req, res) => {
  const result = await handleLookup(
    { method: req.method, query: req.query as Record<string, unknown> },
    {
      fetch: globalThis.fetch,
      // Overridable so emulator tests can point at a local mock catalog.
      openLibraryBaseUrl: process.env.OPEN_LIBRARY_BASE_URL ?? "https://openlibrary.org",
      googleBooksBaseUrl: process.env.GOOGLE_BOOKS_BASE_URL ?? "https://www.googleapis.com",
    },
  );
  res.status(result.status).set(result.headers).send(JSON.stringify(result.body));
});

/**
 * Sign-in bookkeeping, saved guides and the admin pages' API, behind the Hosting rewrite /api/**.
 * It handles the most varied public input, so it runs as its own account, api-fn@, which can use
 * Firestore but can't read the AI key. Whether the included AI is on comes from MANAGED_AI_ENABLED.
 */
// `secrets: []` rather than leaving it out: firebase deploy only updates a function's secrets when
// the option is present, so without it Cloud Run would keep the key `api` used to have and refuse
// to start api-fn@, which can't read it.
export const api = onRequest({ cors: false, invoker: "public", serviceAccount: "api-fn@", timeoutSeconds: 30, secrets: [] }, async (req, res) => {
  send(res, await handleApi(toHttpRequest(req), deps()));
});

/**
 * The included-key AI proxy. A guide takes a minute or two, longer than the 60 s Firebase Hosting
 * allows a rewrite, so in production the web app calls this function's own URL (cross-origin, with
 * CORS limited to the app's origins) rather than going through /api/ai.
 */
export const ai = onRequest(
  {
    cors: false,
    invoker: "public",
    serviceAccount: aiAccount,
    timeoutSeconds: 300,
    memory: "512MiB",
    cpu: 1,
    concurrency: 40,
    maxInstances: 10,
    secrets,
  },
  async (req, res) => {
    const d = deps();
    send(res, await handleAiProxy(toHttpRequest(req), { ...d, apiKey: readKey(d.config.managedAiEnabled), fetch: globalThis.fetch, log: console.warn }));
  },
);

/**
 * Background scans (functions/src/scans.ts): `api` records a scan in Firestore, which starts this
 * function to run it. It makes the scan's AI requests with the included key, so like `ai` it runs as
 * app-fn@, the only account that can read the key. A scan is never retried automatically (its AI
 * requests already fall back between models, and a repeat would cost again); the person can try
 * again from History. It gives up after 8 minutes (WORKER_DEADLINE_MS), within its 9-minute limit.
 */
export const scanWorker = onDocumentCreated(
  {
    document: "scans/{id}",
    serviceAccount: aiAccount,
    timeoutSeconds: 540,
    memory: "512MiB",
    cpu: 1,
    // A scan mostly waits on the AI provider, so one instance can run many at once.
    concurrency: 20,
    maxInstances: 10,
    retry: false,
    secrets,
  },
  async (event) => {
    const d = deps();
    await runScan(event.params.id, { config: d.config, store: d.store, apiKey: readKey(d.config.managedAiEnabled), fetch: globalThis.fetch, log: console.warn });
  },
);
