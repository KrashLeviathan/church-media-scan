import { useSyncExternalStore } from "react";
import type { Auth, User } from "firebase/auth";
import type { FeaturesView } from "./features";
import type { ProviderId } from "./providers";
import type { Level, Routing } from "./routing";

/**
 * Optional Google sign-in. Signing in is only needed for the included AI key and the admin page;
 * everything else works without an account.
 *
 * Firebase Auth is loaded on demand (it's a large module), using the project's config from
 * Firebase Hosting's reserved /__/firebase/init.json. The auth domain is this site itself, so the
 * sign-in popup is same-origin (Hosting serves /__/auth/* on every domain it serves).
 * On localhost and 127.0.0.1 it uses the Auth emulator instead.
 */

/** What the server says about the signed-in person (POST /api/session). */
export interface Session {
  email: string;
  displayName: string | null;
  photoURL: string | null;
  isAdmin: boolean;
  allowed: boolean;
  managed: {
    provider: ProviderId;
    /** The models for each scan level, with fallbacks, as an admin set them. */
    routing: Routing;
    /** The deployment has the key and an admin hasn't switched the included AI off. */
    configured: boolean;
    /** 0 means no limit. */
    dailyRequestLimit: number;
    usedToday: number;
  } | null;
  /** The scan page's slider stop this person last chose, on any device; null until they first move it. */
  level?: Level | null;
  /** A canary tester, who gets features before everyone (see functions/src/features.ts). */
  canary?: boolean;
  /** The features that are on for this person (absent from an older server: all off). */
  features?: FeaturesView;
}

/**
 * What the menu button shows for the person last signed in on this device, kept so it can draw their
 * avatar while the saved sign-in is still being restored, instead of "Menu" and then the avatar.
 */
export interface AccountHint {
  name: string;
  photoURL: string | null;
}

export type AccountState =
  | { status: "loading"; hint: AccountHint | null }
  | { status: "signedOut"; error?: string }
  | { status: "signedIn"; email: string; displayName: string | null; photoURL: string | null; session: Session | null; error?: string };

const isLocal = () => ["127.0.0.1", "localhost"].includes(window.location.hostname);

const HINT_KEY = "cms.accountHint.v1";

function readHint(): AccountHint | null {
  try {
    const v = JSON.parse(window.localStorage.getItem(HINT_KEY) ?? "null") as Partial<AccountHint> | null;
    if (!v || typeof v.name !== "string" || !v.name) return null;
    return { name: v.name, photoURL: typeof v.photoURL === "string" ? v.photoURL : null };
  } catch {
    return null;
  }
}

function writeHint(hint: AccountHint | null) {
  try {
    if (hint) window.localStorage.setItem(HINT_KEY, JSON.stringify(hint));
    else window.localStorage.removeItem(HINT_KEY);
  } catch {
    // Storage blocked: the button just shows "Menu" until sign-in is restored.
  }
}

let state: AccountState = { status: "loading", hint: readHint() };
const listeners = new Set<() => void>();
function setState(next: AccountState) {
  state = next;
  for (const l of listeners) l();
}

let authPromise: Promise<Auth> | null = null;
let currentUser: User | null = null;

async function loadAuth(): Promise<Auth> {
  const [{ initializeApp }, authMod] = await Promise.all([import("firebase/app"), import("firebase/auth")]);
  const local = isLocal();
  const config = local
    ? { apiKey: "demo-api-key", projectId: "demo-church-media-scan", appId: "demo-app" }
    : ((await (await fetch("/__/firebase/init.json")).json()) as Record<string, string>);
  const app = initializeApp({ ...config, authDomain: window.location.host });
  const auth = authMod.initializeAuth(app, {
    persistence: [authMod.indexedDBLocalPersistence, authMod.browserLocalPersistence],
  });
  if (local) authMod.connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  authMod.onAuthStateChanged(auth, (user) => {
    currentUser = user;
    if (!user) {
      writeHint(null);
      return setState({ status: "signedOut" });
    }
    // Only the first letter of the name is ever drawn, so that's all that's kept.
    writeHint({ name: (user.displayName || user.email || "?").trim().slice(0, 1), photoURL: user.photoURL });
    const base = { status: "signedIn" as const, email: user.email ?? "", displayName: user.displayName, photoURL: user.photoURL };
    setState({ ...base, session: null });
    void loadSession(user).then(
      (session) => currentUser === user && setState({ ...base, session }),
      (e: unknown) => currentUser === user && setState({ ...base, session: null, error: e instanceof Error ? e.message : "Couldn't check your access." }),
    );
  });
  return auth;
}

function auth(): Promise<Auth> {
  authPromise ??= loadAuth().catch((e: unknown) => {
    authPromise = null;
    setState({ status: "signedOut", error: "Sign-in isn't available right now." });
    throw e;
  });
  return authPromise;
}

async function loadSession(user: User): Promise<Session> {
  const res = await fetch("/api/session", { method: "POST", headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
  const body = (await res.json().catch(() => null)) as (Session & { error?: { message?: string } }) | null;
  if (!res.ok || !body) throw new Error(body?.error?.message ?? "Couldn't check your access. Try again later.");
  return body;
}

/** Starts restoring any saved sign-in. Call once on pages that show the account. */
export function initAccount(): void {
  void auth().catch(() => {});
}

export async function signIn(): Promise<void> {
  const [a, { GoogleAuthProvider, signInWithPopup, browserPopupRedirectResolver }] = await Promise.all([auth(), import("firebase/auth")]);
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  try {
    await signInWithPopup(a, provider, browserPopupRedirectResolver);
  } catch (e) {
    const code = (e as { code?: string }).code ?? "";
    if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") return;
    const message = code === "auth/popup-blocked" ? "Your browser blocked the sign-in window. Allow pop-ups for this site and try again." : "Sign-in didn't work. Try again.";
    setState({ status: "signedOut", error: message });
  }
}

export async function signOut(): Promise<void> {
  const [a, { signOut: doSignOut }] = await Promise.all([auth(), import("firebase/auth")]);
  await doSignOut(a);
}

/** A fresh ID token for the signed-in person (refreshed automatically when near expiry). */
export async function idToken(): Promise<string> {
  await auth();
  if (!currentUser) throw new Error("Not signed in.");
  return currentUser.getIdToken();
}

/** Calls our own API with the person's ID token. */
export async function apiFetch<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? "GET",
    headers: { Authorization: `Bearer ${await idToken()}`, ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const body = (await res.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;
  if (!res.ok || !body) throw new Error(body?.error?.message ?? `Request failed (HTTP ${res.status}).`);
  return body;
}

/** Remembers the slider stop for the signed-in account, so it follows them to their other devices. */
export async function saveAccountLevel(level: Level): Promise<void> {
  await apiFetch("/api/prefs", { method: "PUT", body: { level } });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAccount(): AccountState {
  return useSyncExternalStore(subscribe, () => state);
}

/** The included AI, if this person may use it and it's set up. */
export function managedAi(account: AccountState): NonNullable<Session["managed"]> | null {
  if (account.status !== "signedIn" || !account.session?.allowed) return null;
  const m = account.session.managed;
  return m?.configured ? m : null;
}
