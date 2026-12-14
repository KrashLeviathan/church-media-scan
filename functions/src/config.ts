/**
 * Server configuration for accounts and the included ("managed") AI key.
 *
 * Everything here is read from environment variables. In production they come from
 * functions/.env.<project-id>, which the deploy workflow writes from GitHub Actions variables, and
 * the API key comes from Secret Manager. In the emulator they come from
 * functions/.env.demo-church-media-scan (committed, test values only), functions/.env.local
 * (git-ignored, for your own dev overrides) or the environment.
 */

import { defaultRouting, type Routing } from "./routing.js";

export const PROVIDER_IDS = ["anthropic", "openai", "gemini"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const DEFAULT_DAILY_REQUEST_LIMIT = 60;
export const DEFAULT_GUEST_GUIDES_PER_DAY = 2000;

export interface ServerConfig {
  /** Lower-cased Google account emails that may use the admin pages. */
  adminEmails: Set<string>;
  /** Which provider the included key belongs to. */
  provider: ProviderId;
  /** The models for each scan level until an admin changes them on /admin (see routing.ts). */
  defaultRouting: Routing;
  /**
   * Whether the deployment has the included AI's key (MANAGED_AI_ENABLED=true). Set by the deploy,
   * not read from the key: `api` reports this to the browser and has no access to the key, and `ai`
   * treats the key as missing while it's off. In the emulator it defaults to whether a key is set.
   * Admins can also switch the included AI off on /admin (AppSettings.includedAiEnabled).
   */
  managedAiEnabled: boolean;
  /** Default AI requests per person per day (a scan is about 3); admins can change it on /admin. */
  defaultDailyRequestLimit: number;
  /** Guides all guests together may save per day (they need no account, so this bounds storage). */
  guestGuidesPerDay: number;
  /** Origins allowed to call the AI proxy directly (it is reached cross-origin in production). */
  allowedOrigins: Set<string>;
  /** Tests only: send AI requests here (as <base>/<provider>/<path>) instead of the real APIs. */
  upstreamBaseUrl: string | null;
  emulator: boolean;
  /** The Google Cloud project, for the admin page's links to its consoles; null when unknown. */
  projectId: string | null;
}

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

const MODEL_NAME = /^[\w.-]{1,100}$/;

export function loadConfig(env: Record<string, string | undefined> = process.env): ServerConfig {
  const provider = (PROVIDER_IDS as readonly string[]).includes(env.MANAGED_AI_PROVIDER ?? "")
    ? (env.MANAGED_AI_PROVIDER as ProviderId)
    : "gemini";
  // Older deployments chose models with these; they now only change the defaults admins start from.
  const model = env.MANAGED_AI_MODEL?.trim() || undefined;
  const reviewModel = env.MANAGED_AI_REVIEW_MODEL?.trim() || undefined;
  const decisionModel = provider === "gemini" ? env.MANAGED_AI_DECISION_MODEL?.trim() || undefined : undefined;
  for (const m of [model, reviewModel, decisionModel]) {
    if (m && !MODEL_NAME.test(m)) throw new Error("Invalid MANAGED_AI_MODEL, MANAGED_AI_REVIEW_MODEL or MANAGED_AI_DECISION_MODEL");
  }

  const emulator = env.FUNCTIONS_EMULATOR === "true";
  const project = env.GCLOUD_PROJECT ?? env.GCP_PROJECT ?? "";
  const origins = new Set(list(env.APP_ORIGINS ?? "https://churchmediascan.com,https://www.churchmediascan.com"));
  if (project) {
    origins.add(`https://${project}.web.app`);
    origins.add(`https://${project}.firebaseapp.com`);
  }
  if (emulator) {
    for (const o of ["http://127.0.0.1:5002", "http://localhost:5002", "http://127.0.0.1:5173", "http://localhost:5173"]) origins.add(o);
  }
  const enabled = env.MANAGED_AI_ENABLED?.trim().toLowerCase();
  const managedAiEnabled = enabled ? enabled === "true" : emulator && !!env.MANAGED_AI_API_KEY?.trim();
  const limit = Number.parseInt(env.DAILY_REQUEST_LIMIT ?? "", 10);
  const guestGuides = Number.parseInt(env.GUEST_GUIDES_PER_DAY ?? "", 10);

  return {
    adminEmails: new Set(list(env.ADMIN_EMAILS).map((e) => e.toLowerCase())),
    provider,
    defaultRouting: defaultRouting(provider, { model, reviewModel, decisionModel }),
    managedAiEnabled,
    defaultDailyRequestLimit: Number.isFinite(limit) && limit >= 0 ? limit : DEFAULT_DAILY_REQUEST_LIMIT,
    guestGuidesPerDay: Number.isFinite(guestGuides) && guestGuides >= 0 ? guestGuides : DEFAULT_GUEST_GUIDES_PER_DAY,
    allowedOrigins: origins,
    // Never honoured outside the emulator, so a stray variable can't redirect production traffic.
    upstreamBaseUrl: emulator ? env.AI_UPSTREAM_BASE_URL?.replace(/\/+$/, "") || null : null,
    emulator,
    projectId: project || null,
  };
}
