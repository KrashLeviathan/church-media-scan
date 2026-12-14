import { idToken } from "./account";
import type { Level } from "./routing";
import type { MediaType } from "./schema";
import { SharePayload } from "./share";

/**
 * Saved guides (functions/src/guides.ts). Each finished guide is saved for 30 days under a short
 * random key, which makes the share link (/r/<key>) and lets its owner find it again on /history.
 *
 * The owner is the signed-in account, or else this browser: a random guest key kept in
 * localStorage, sent as X-Guest-Key. Only the owner can list or delete their guides; anyone with a
 * guide's link can open that one guide.
 */

export const GUIDE_PATH_PREFIX = "/r/";
export const RETENTION_DAYS = 30;
const GUEST_KEY = "cms.guestKey.v1";

export interface SavedRef {
  id: string;
  createdAt: string;
  expiresAt: string;
}

export interface GuideSummary extends SavedRef {
  title: string;
  creator: string;
  mediaType: MediaType;
  year: string;
  /** When it joined the list: saved, or (shared guides) first opened. */
  addedAt: string;
  /** Someone else's guide, added when this person opened its link. */
  shared: boolean;
  /** "quick" for a quick check from fast mode; absent for a full guide. */
  kind?: "quick";
  /** The scan page's slider stop it was made at (1 to 4); absent for older guides. */
  level?: Level;
}

export interface OpenedGuide extends SavedRef {
  payload: SharePayload;
}

export class GuideError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** This browser's guest key, made on first use unless `create` is false. */
export function guestKey(create = true): string | null {
  const s = storage();
  const existing = s?.getItem(GUEST_KEY);
  if (existing && /^[\w-]{32,64}$/.test(existing)) return existing;
  if (!create || !s) return null;
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const key = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  s.setItem(GUEST_KEY, key);
  return key;
}

/** Who is asking: the signed-in account, or this browser's guest key. */
export async function ownerHeaders(signedIn: boolean, create = true): Promise<Record<string, string> | null> {
  if (signedIn) return { Authorization: `Bearer ${await idToken()}` };
  const key = guestKey(create);
  return key ? { "X-Guest-Key": key } : null;
}

async function request<T>(path: string, init: { method?: string; headers?: Record<string, string>; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? "GET",
    headers: { ...init.headers, ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    signal: init.signal,
  });
  const body = (await res.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;
  if (!res.ok || !body) throw new GuideError(body?.error?.message ?? `Request failed (HTTP ${res.status}).`, res.status);
  return body;
}

export function guideUrl(id: string, origin = window.location.origin): string {
  return `${origin}${guidePath(id)}`;
}

/** A saved guide's path, /r/<key>. */
export const guidePath = (id: string) => `${GUIDE_PATH_PREFIX}${id}`;

/** The guide key in a /r/<key> path, if there is one. */
export function guideIdFromPath(path: string): string | null {
  const m = /^\/r\/([\w-]{16})\/?$/.exec(path);
  return m ? m[1]! : null;
}

export async function saveGuide(payload: SharePayload, signedIn: boolean): Promise<SavedRef> {
  const headers = (await ownerHeaders(signedIn))!;
  return request<SavedRef>("/api/guides", { method: "POST", headers, body: { payload } });
}

/** The caller's saved guides, newest first. A browser that has never saved one has none. */
export async function listGuides(signedIn: boolean): Promise<GuideSummary[]> {
  const headers = await ownerHeaders(signedIn, false);
  if (!headers) return [];
  return (await request<{ guides: GuideSummary[] }>("/api/guides", { headers })).guides;
}

export async function deleteGuide(id: string, signedIn: boolean): Promise<void> {
  const headers = (await ownerHeaders(signedIn, false)) ?? {};
  await request(`/api/guides/${id}`, { method: "DELETE", headers });
}

/**
 * Puts a guide someone shared into this person's history (it does nothing for their own guides).
 * Signed out, that's this browser's history, so it makes a guest key if there isn't one yet.
 */
export async function keepGuide(id: string, signedIn: boolean): Promise<{ added: boolean; mine: boolean }> {
  const headers = (await ownerHeaders(signedIn))!;
  return request(`/api/guides/${id}/keep`, { method: "POST", headers });
}

/** Moves guides saved on this browser before signing in into the account. Returns how many moved. */
export async function claimGuestGuides(): Promise<number> {
  const key = guestKey(false);
  if (!key) return 0;
  const res = await request<{ moved: number }>("/api/guides/claim", {
    method: "POST",
    headers: { Authorization: `Bearer ${await idToken()}`, "X-Guest-Key": key },
  });
  return res.moved;
}

/** Opens a guide by its key. Throws GuideError (status 404 once it has expired). */
export async function openGuide(id: string, signal?: AbortSignal): Promise<OpenedGuide> {
  const body = await request<{ id: string; payload: unknown; createdAt: string; expiresAt: string }>(`/api/guides/${id}`, { signal });
  const parsed = SharePayload.safeParse(body.payload);
  if (!parsed.success) throw new GuideError("This guide couldn't be read.", 422);
  return { id: body.id, createdAt: body.createdAt, expiresAt: body.expiresAt, payload: parsed.data };
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** "today", "in 1 day", "in 12 days". */
export function expiresIn(iso: string, now = Date.now()): string {
  const days = Math.floor((new Date(iso).getTime() - now) / 86_400_000);
  return days <= 0 ? "today" : days === 1 ? "in 1 day" : `in ${days} days`;
}

/** Saving a guide that was just made: the share bar waits for it, and falls back to a long link. */
export type SaveState = { status: "saving" } | { status: "saved"; ref: SavedRef } | { status: "failed"; message: string };

export type FeedbackReason = "wrong_title" | "missed" | "inaccurate" | "slow" | "other";

export interface GuideFeedback {
  rating: "up" | "down";
  reasons?: FeedbackReason[];
  comment?: string;
}

/** Sends (or changes) this person's anonymous feedback on a saved guide. */
export async function sendFeedback(id: string, feedback: GuideFeedback, signedIn: boolean): Promise<GuideFeedback> {
  const headers = (await ownerHeaders(signedIn))!;
  return request<GuideFeedback>(`/api/guides/${id}/feedback`, { method: "PUT", headers, body: feedback });
}
