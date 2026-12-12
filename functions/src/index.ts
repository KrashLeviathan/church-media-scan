import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { defineSecret } from "firebase-functions/params";
import { setGlobalOptions } from "firebase-functions/v2";
import { onRequest, type Request } from "firebase-functions/v2/https";
import { handleAiProxy } from "./aiProxy.js";
import { handleApi } from "./api.js";
import { loadConfig } from "./config.js";
import { FirestoreStore } from "./firestoreStore.js";
import type { HttpRequest, HttpResult } from "./http.js";
import { handleLookup } from "./lookup.js";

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
 * The runtime identity of `api` and `ai` (infra/terraform/iam.tf). Spelled out in full because
 * `firebase deploy` compares it with the secret's IAM members as written: the "app-fn@" shorthand
 * would never match, so every deploy would try to grant the secret to an invalid member.
 */
const project = process.env.GCLOUD_PROJECT;
const appAccount = project ? `app-fn@${project}.iam.gserviceaccount.com` : "app-fn@";
const secrets = emulator ? [] : [managedAiKey];

function readKey(): string | undefined {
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

/** Sign-in bookkeeping and the admin pages' API, behind the Hosting rewrite /api/**. */
// `api` binds the secret too, only to tell signed-in people whether the included AI is set up.
export const api = onRequest({ cors: false, invoker: "public", serviceAccount: appAccount, timeoutSeconds: 30, secrets }, async (req, res) => {
  send(res, await handleApi(toHttpRequest(req), { ...deps(), keyConfigured: !!readKey() }));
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
    serviceAccount: appAccount,
    timeoutSeconds: 300,
    memory: "512MiB",
    cpu: 1,
    concurrency: 40,
    maxInstances: 10,
    secrets,
  },
  async (req, res) => {
    send(res, await handleAiProxy(toHttpRequest(req), { ...deps(), apiKey: readKey(), fetch: globalThis.fetch, log: console.warn }));
  },
);
