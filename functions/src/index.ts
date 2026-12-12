import { setGlobalOptions } from "firebase-functions/v2";
import { onRequest } from "firebase-functions/v2/https";
import { handleLookup } from "./lookup.js";

// Small limits keep a public, unauthenticated endpoint cheap to run and hard to abuse.
// For production, consider enabling Firebase App Check as well (see README).
setGlobalOptions({ region: "us-central1", maxInstances: 5, memory: "256MiB", timeoutSeconds: 15 });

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
