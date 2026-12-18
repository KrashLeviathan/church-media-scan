import { useEffect, useState } from "react";
import type { AccountState } from "./account";

/**
 * Features an admin rolls out step by step on /admin (off, admins, canary testers, everyone; see
 * functions/src/features.ts). Signed in, the session says what is on for this person; signed out,
 * GET /api/features says what is on for guests. Anything unknown or unreadable counts as off.
 */

/** Follow-up questions' limits, from the admin's settings. */
export interface FollowUpConfig {
  /** Questions per guide with the included AI; -1 means no limit. Own keys have none. */
  perGuide: number;
  /** Web searches per answer; 0 answers from the guide and the AI's own knowledge. */
  maxSearches: number;
  /** Longest question, in characters. */
  maxQuestionChars: number;
}

export interface FeaturesView {
  followUps: FollowUpConfig | null;
  /** Whether included-AI scans run on the server, so they finish even if the page is closed. */
  backgroundScans: boolean;
}

export const NO_FEATURES: FeaturesView = { followUps: null, backgroundScans: false };

const isConfig = (v: unknown): v is FollowUpConfig =>
  !!v &&
  typeof v === "object" &&
  ["perGuide", "maxSearches", "maxQuestionChars"].every((k) => typeof (v as Record<string, unknown>)[k] === "number");

/** Keeps only what the app understands. */
export function parseFeatures(v: unknown): FeaturesView {
  const raw = v as { followUps?: unknown; backgroundScans?: unknown } | null;
  const f = raw?.followUps;
  return { followUps: isConfig(f) ? f : null, backgroundScans: raw?.backgroundScans === true };
}

let guestFeatures: Promise<FeaturesView> | null = null;

/** What is on for people who aren't signed in; fetched once per page. */
export function loadGuestFeatures(): Promise<FeaturesView> {
  guestFeatures ??= fetch("/api/features")
    .then((r) => (r.ok ? r.json() : null))
    .then((body: { features?: unknown } | null) => parseFeatures(body?.features))
    .catch(() => NO_FEATURES);
  return guestFeatures;
}

/** The features that are on for whoever is reading; undefined while that isn't known yet. */
export function useFeatures(account: AccountState): FeaturesView | undefined {
  const [guest, setGuest] = useState<FeaturesView | undefined>(undefined);
  // A signed-in person whose session couldn't be read is treated as a guest.
  const needsGuest = account.status === "signedOut" || (account.status === "signedIn" && !account.session && !!account.error);
  useEffect(() => {
    if (!needsGuest) return;
    let cancelled = false;
    void loadGuestFeatures().then((f) => !cancelled && setGuest(f));
    return () => {
      cancelled = true;
    };
  }, [needsGuest]);
  if (account.status === "signedIn" && account.session) return parseFeatures(account.session.features);
  return needsGuest ? guest : undefined;
}
