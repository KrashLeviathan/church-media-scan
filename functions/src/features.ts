import type { AppSettings, FeatureScope } from "./store.js";

/**
 * Features that are rolled out step by step. Each has a scope an admin sets on /admin → Settings:
 * off, admins only, canary testers (people an admin marked on /admin → People, plus admins), or
 * everyone, guests included.
 *
 * The browser learns what applies to it from POST /api/session (signed in) or GET /api/features
 * (signed out), and the included-AI proxy checks it again for the requests a feature makes.
 */

/** Who is asking, as far as feature scopes go. */
export interface Viewer {
  signedIn: boolean;
  isAdmin: boolean;
  canary: boolean;
}

export const GUEST: Viewer = { signedIn: false, isAdmin: false, canary: false };

export function featureOn(scope: FeatureScope, who: Viewer): boolean {
  if (scope === "all") return true;
  if (!who.signedIn) return false;
  if (scope === "canary") return who.isAdmin || who.canary;
  if (scope === "admins") return who.isAdmin;
  return false;
}

/** The follow-up questions' limits, as the browser gets them. */
export interface FollowUpConfig {
  /** Questions per guide with the included AI; -1 means no limit. Own keys have none. */
  perGuide: number;
  /** Web searches per answer; 0 answers from the AI's own knowledge. */
  maxSearches: number;
  /** Longest question, in characters. */
  maxQuestionChars: number;
}

/** What the browser is told: each feature's settings when it's on for this person, null when it's off. */
export interface FeaturesView {
  followUps: FollowUpConfig | null;
  /**
   * Background scans: with the included AI, a scan runs on the server and finishes even if the page
   * is closed (see scans.ts). The browser uses them only with the included AI.
   */
  backgroundScans: boolean;
}

export function featuresView(settings: AppSettings, who: Viewer): FeaturesView {
  return {
    followUps: featureOn(settings.features.followUps, who)
      ? { perGuide: settings.followUpsPerGuide, maxSearches: settings.followUpMaxSearches, maxQuestionChars: settings.followUpMaxQuestionChars }
      : null,
    backgroundScans: featureOn(settings.features.backgroundScans, who),
  };
}

/** Default follow-up limits; admins change them on /admin. */
export const DEFAULT_FOLLOW_UP_LIMITS = { followUpsPerGuide: 10, followUpMaxSearches: 2, followUpMaxQuestionChars: 500 } as const;

/** Allowed ranges for the follow-up limits. */
export const FOLLOW_UP_RANGES: [keyof typeof DEFAULT_FOLLOW_UP_LIMITS, number, number][] = [
  ["followUpsPerGuide", -1, 1000],
  ["followUpMaxSearches", 0, 8],
  ["followUpMaxQuestionChars", 50, 2000],
];
