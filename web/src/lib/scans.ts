import { useEffect, useSyncExternalStore } from "react";
import { idToken, type AccountState } from "./account";
import type { CatalogRecord } from "./lookup";
import type { Level } from "./routing";
import type { Identification, MediaType } from "./schema";

/**
 * Background scans (functions/src/scans.ts): with the included AI, and when an admin has turned them on
 * for this person, a scan runs on the server, so it finishes even if this page is closed. Its guide is
 * saved to History as usual; until it's opened, the menu shows a badge and History tags it "New".
 * A scan never gets the photo: the page reads the cover first and sends what it found.
 */

export type ScanStatus = "queued" | "researching" | "writing" | "checking" | "saving" | "done" | "failed" | "cancelled";

export interface ScanView {
  id: string;
  level: Level;
  status: ScanStatus;
  title: string;
  creator: string;
  mediaType: MediaType;
  year: string;
  guideId: string | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** False once it's more than half done (a full guide writing up, a quick check under way): it will finish. */
  canCancel: boolean;
  canRetry: boolean;
}

export type StartScan =
  | { level: 3 | 4; identification: Identification; catalog: CatalogRecord[]; reviewPrompt?: string }
  | { level: 1 | 2; identification: Identification }
  | { level: 1 | 2; typedQuery: string };

export class ScanError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
    /** The scan as it now stands, when the server said (a cancel that came too late). */
    readonly scan: ScanView | null = null,
  ) {
    super(message);
    this.name = "ScanError";
  }
}

export const isActive = (s: ScanStatus) => s === "queued" || s === "researching" || s === "writing" || s === "checking" || s === "saving";
export const isGuideLevel = (level: Level | undefined) => level === undefined || level >= 3;

async function request<T>(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? "GET",
    headers: { Authorization: `Bearer ${await idToken()}`, ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    signal: init.signal,
  });
  const body = (await res.json().catch(() => null)) as (T & { error?: { message?: string; code?: string }; scan?: ScanView }) | null;
  if (!res.ok || !body) {
    throw new ScanError(body?.error?.message ?? `Request failed (HTTP ${res.status}).`, res.status, body?.error?.code ?? null, body?.scan ?? null);
  }
  return body;
}

export async function startScan(scan: StartScan, signal?: AbortSignal): Promise<ScanView> {
  const { scan: view } = await request<{ scan: ScanView }>("/api/scans", { method: "POST", body: scan, signal });
  changed();
  return view;
}

export async function getScan(id: string, signal?: AbortSignal): Promise<ScanView> {
  return (await request<{ scan: ScanView }>(`/api/scans/${id}`, { signal })).scan;
}

/** Stops a scan. Throws a ScanError with code "conflict" (and the scan) once it's too far along. */
export async function cancelScan(id: string): Promise<ScanView> {
  const { scan } = await request<{ scan: ScanView }>(`/api/scans/${id}/cancel`, { method: "POST" });
  changed();
  return scan;
}

export async function retryScan(id: string, reviewPrompt?: string): Promise<ScanView> {
  const { scan } = await request<{ scan: ScanView }>(`/api/scans/${id}/retry`, { method: "POST", body: reviewPrompt ? { reviewPrompt } : {} });
  changed();
  return scan;
}

/** Takes a failed scan off the list, or marks a finished one as seen. */
export async function dismissScan(id: string): Promise<void> {
  await request(`/api/scans/${id}`, { method: "DELETE" });
  changed();
}

// The signed-in person's scans (running, failed, finished but not yet opened), shared by the menu's
// badge, History and the scan page, and refreshed while any is running.

interface ScansState {
  /** null until loaded, and for anyone who can't have background scans. */
  scans: ScanView[] | null;
}

let state: ScansState = { scans: null };
const listeners = new Set<() => void>();
let owner: string | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let loading: Promise<void> | null = null;

/** How often to look again while a scan is running. */
const POLL_MS = 10_000;

function set(next: ScansState) {
  state = next;
  for (const l of listeners) l();
}

async function load(): Promise<void> {
  if (!owner) return;
  const who = owner;
  try {
    const { scans } = await request<{ scans: ScanView[] }>("/api/scans");
    if (owner === who) set({ scans });
  } catch {
    // The badge and History's running list are extras: keep what we had.
  }
  if (timer) clearTimeout(timer);
  timer = owner === who && state.scans?.some((s) => isActive(s.status)) ? setTimeout(() => void refreshScans(), POLL_MS) : null;
}

/** Loads the list again (after starting, cancelling or opening a scan). */
export function refreshScans(): Promise<void> {
  loading ??= load().finally(() => (loading = null));
  return loading;
}

/** Something changed here: look again. */
function changed() {
  void refreshScans();
}

/** Whether this person may have background scans: signed in with access to the included AI, and the feature on for them. */
function eligible(account: AccountState | undefined): string | null {
  if (account?.status !== "signedIn" || !account.session) return null;
  const { allowed, managed, features } = account.session;
  return allowed && managed && features?.backgroundScans ? account.email : null;
}

/** The signed-in person's background scans, kept up to date; null while unknown or for anyone without the included AI. */
export function useScans(account: AccountState | undefined): ScanView[] | null {
  const who = eligible(account);
  useEffect(() => {
    if (who === owner) return;
    owner = who;
    if (timer) clearTimeout(timer);
    timer = null;
    set({ scans: null });
    if (who) void refreshScans();
  }, [who]);
  const scans = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state.scans,
  );
  return who ? scans : null;
}

/** Finished guides not opened yet: the menu's badge. */
export const newResults = (scans: ScanView[] | null) => scans?.filter((s) => s.status === "done" && s.guideId) ?? [];

/** What a scan is doing, in words for its busy screen and History. */
export function statusText(s: Pick<ScanView, "status" | "level">): string {
  switch (s.status) {
    case "queued":
      return "Waiting to start";
    case "researching":
      return "Searching reviews";
    case "writing":
      return "Writing the guide";
    case "checking":
      return "Answering the big questions";
    case "saving":
      return "Saving";
    case "done":
      return "Ready";
    case "failed":
      return "Didn't finish";
    case "cancelled":
      return "Cancelled";
  }
}
