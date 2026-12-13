import { assertFails, initializeTestEnvironment, type RulesTestContext, type RulesTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc, updateDoc } from "firebase/firestore";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Only the functions (Admin SDK, which bypasses the rules) use Firestore. The privacy model relies on
// firestore.rules denying every browser read and write: this checks it, against the rules the
// Firestore emulator loaded from firebase.json (the same file infra/terraform/accounts.tf deploys).

const PROJECT_ID = "demo-church-media-scan";
// ADMIN_EMAILS in functions/.env.demo-church-media-scan: being an admin must not open Firestore either.
const ADMIN = "admin@example.com";
const USER = "rules-person@example.com";

// Every collection the functions use. A new one should be added here.
const COLLECTIONS = ["members", "usage", "usageDaily", "config", "guides", "guideRefs", "quotas"] as const;

/** Document ids shaped like the ones the functions use, so "my own document" is covered too. */
const ids = (email: string, uid: string) => [`rules-test-${Date.now()}`, email, uid];

let env: RulesTestEnvironment;
const seeded: { col: string; id: string }[] = [];

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { host: "127.0.0.1", port: 8080 } });
  // Seed one existing document per collection, so reads and updates hit real documents, not only
  // missing ones. Unique ids: the integration and e2e tests share this emulator.
  await env.withSecurityRulesDisabled(async (ctx) => {
    for (const col of COLLECTIONS) {
      const id = `rules-test-seed-${Date.now()}`;
      await setDoc(doc(ctx.firestore(), col, id), { owner: USER, createdAt: Date.now() });
      seeded.push({ col, id });
    }
  });
});

afterAll(async () => {
  await env?.withSecurityRulesDisabled(async (ctx) => {
    for (const { col, id } of seeded) await deleteDoc(doc(ctx.firestore(), col, id));
  });
  await env?.cleanup();
});

const clients: [string, () => RulesTestContext, string, string][] = [
  ["a client that isn't signed in", () => env.unauthenticatedContext(), "", ""],
  [
    "a signed-in Google user",
    () => env.authenticatedContext("rules-uid-person", { email: USER, email_verified: true, firebase: { sign_in_provider: "google.com" } }),
    USER,
    "rules-uid-person",
  ],
  [
    "a signed-in admin",
    () => env.authenticatedContext("rules-uid-admin", { email: ADMIN, email_verified: true, firebase: { sign_in_provider: "google.com" } }),
    ADMIN,
    "rules-uid-admin",
  ],
];

describe("firestore.rules (emulated)", () => {
  describe.each(clients)("%s", (_name, context, email, uid) => {
    it.each(COLLECTIONS)("can neither read nor write %s", async (col) => {
      const db = context().firestore();
      const seed = seeded.find((s) => s.col === col)!;

      await assertFails(getDocs(collection(db, col)));
      await assertFails(getDoc(doc(db, col, seed.id)));
      await assertFails(updateDoc(doc(db, col, seed.id), { owner: "someone else" }));
      await assertFails(deleteDoc(doc(db, col, seed.id)));
      for (const id of ids(email || "guest@example.com", uid || "guest")) {
        await assertFails(getDoc(doc(db, col, id)));
        await assertFails(setDoc(doc(db, col, id), { owner: email, allowed: true, isAdmin: true }));
      }
    });

    it("can't reach a collection the functions don't use, or a subcollection", async () => {
      const db = context().firestore();
      await assertFails(setDoc(doc(db, "anything", "x"), { a: 1 }));
      await assertFails(getDocs(collection(db, "members", USER, "private")));
    });
  });

  it("left the seeded documents untouched", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      for (const { col, id } of seeded) {
        const snap = await getDoc(doc(ctx.firestore(), col, id));
        expect(snap.exists(), `${col}/${id}`).toBe(true);
        expect(snap.get("owner")).toBe(USER);
      }
    });
  });
});
