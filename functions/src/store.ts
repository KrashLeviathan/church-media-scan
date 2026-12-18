import type { Identification } from "../../web/src/lib/schema";
import type { ProviderId } from "./config.js";
import { addTime, emptyLatency, type Latency } from "./latency.js";
import type { Routing, TaskId } from "./routing.js";
import type { CatalogRecord } from "./types.js";
import { UNPRICED_REQUEST_USD, type Price } from "./usage.js";

/**
 * Everyone who has signed in, plus anyone an admin has added by email before they signed in.
 * Keyed by lower-cased email, so access can be granted before someone's first login.
 */
export interface Member {
  email: string;
  uid: string | null;
  displayName: string | null;
  photoURL: string | null;
  /** May use the included AI key. Admins always may, whatever this says. */
  allowed: boolean;
  allowedChangedBy: string | null;
  allowedChangedAt: string | null;
  firstLoginAt: string | null;
  lastLoginAt: string | null;
  loginCount: number;
  /** Lifetime totals for included-key AI requests. */
  requests: number;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  searches: number;
  lastUsedAt: string | null;
  /** Requests on `usageDay` (UTC), for the daily limit. */
  usageDay: string | null;
  usageDayRequests: number;
  /**
   * Estimated cost of requests on `spendDay` (UTC) and in `spendMonth` (YYYY-MM, UTC), for the
   * spending limits. Requests for a model with no price count as UNPRICED_REQUEST_USD here.
   */
  spendDay: string | null;
  spendDayUsd: number;
  spendMonth: string | null;
  spendMonthUsd: number;
  /** The scan page's slider stop this person last chose (1 to 4), so it follows them to other devices. */
  level: ScanLevel | null;
  /** A canary tester: gets features an admin has rolled out to canaries before everyone (see features.ts). */
  canary: boolean;
  canaryChangedBy: string | null;
  canaryChangedAt: string | null;
  /**
   * Follow-up questions asked with the included AI, per guide, for the per-guide limit. Keyed by a
   * hash of the guide's key (never the key itself); entries older than FOLLOW_UP_RETENTION_DAYS go.
   */
  followUps: Record<string, { count: number; at: string }>;
}

/** Features an admin can roll out step by step on /admin (see features.ts). */
export const FEATURE_IDS = ["followUps", "backgroundScans"] as const;
export type FeatureId = (typeof FEATURE_IDS)[number];
/** Who gets a feature: nobody, admins, canary testers (and admins), or everyone (guests included). */
export const FEATURE_SCOPES = ["off", "admins", "canary", "all"] as const;
export type FeatureScope = (typeof FEATURE_SCOPES)[number];
export const isFeatureScope = (v: unknown): v is FeatureScope => (FEATURE_SCOPES as readonly unknown[]).includes(v);

/** How long a guide's follow-up count is kept: as long as a saved guide lasts, plus a day. */
export const FOLLOW_UP_RETENTION_DAYS = 31;
/** Most guides a member's follow-up counts keep (the oldest go first). */
export const MAX_FOLLOW_UP_GUIDES = 300;

export interface AppSettings {
  /** AI requests per person per day with the included key (a scan is about 3). 0 means no limit. */
  dailyRequestLimit: number;
  /** Price overrides by model name (see usage.ts for the defaults). */
  prices: Record<string, Price>;
  /** Most images one included-AI request may carry (the app sends one photo, on the first step). */
  maxImagesPerRequest: number;
  /** Largest image the included AI accepts, in KB of image data (before base64). */
  maxImageKB: number;
  /** Largest included-AI request body, in KB (images are base64, about 4/3 their size). */
  maxRequestKB: number;
  /** Estimated USD of included-AI requests per person per UTC day and month. 0 means no limit. */
  dailySpendLimitUsd: number;
  monthlySpendLimitUsd: number;
  /**
   * The admin's on/off switch for the included AI. Off, nobody (admins included) can use it, and
   * the app asks for an API key instead. It is on only if the deployment has a key as well
   * (ServerConfig.managedAiEnabled).
   */
  includedAiEnabled: boolean;
  /** The model, and fallbacks, for each part of each scan level (see routing.ts). */
  routing: Routing;
  /** Who gets each feature that is being rolled out (see features.ts). */
  features: Record<FeatureId, FeatureScope>;
  /** Follow-up questions per guide per person with the included AI; -1 means no limit. Admins have none. */
  followUpsPerGuide: number;
  /** Most web searches the AI may run to answer one follow-up question; 0 answers without searching. */
  followUpMaxSearches: number;
  /** Longest follow-up question, in characters. */
  followUpMaxQuestionChars: number;
}

/** Which model of a task's chain a request used: its own, the task's fallback, or the global fallback. */
export type Attempt = "primary" | "fallback" | "global";
export const ATTEMPTS: readonly Attempt[] = ["primary", "fallback", "global"];

/** How one model did at one task on one day, for spotting a model that keeps failing. */
export interface ModelHealth {
  /** Which of the task's models it was when last used. */
  role: Attempt;
  requests: number;
  /** Requests the provider refused or failed, plus answers the app couldn't use (reported by the next attempt). */
  failures: number;
  lastError: string | null;
  lastFailureAt: string | null;
}

export interface UsageEvent {
  at: string;
  email: string;
  provider: string;
  model: string;
  status: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  searches: number;
  /** null when no price is configured for the model. */
  costUsd: number | null;
  durationMs: number;
  /** Which part of which scan level it was for, when the app said (older pages don't). */
  task?: TaskId | null;
  attempt?: Attempt | null;
  /**
   * Set on a fallback request when the app gave up on the previous model for a reason the provider
   * didn't report as an error (its answer was cut off, refused, or not in the expected shape).
   */
  priorFailure?: { model: string; reason: string } | null;
}

export interface DailyUsage {
  day: string;
  requests: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  searches: number;
  costUsd: number;
  unpricedRequests: number;
  byModel: Record<string, { requests: number; costUsd: number; inputTokens: number; outputTokens: number; searches: number; unpricedRequests?: number }>;
  /** Requests and cost per person that day. */
  byUser: Record<string, { requests: number; costUsd: number }>;
  /** Per task, per model: requests and failures (see ModelHealth). */
  byTask?: Record<string, Record<string, ModelHealth>>;
  /** Per task, per model: how long its successful requests took (recorded from v0.6 on). */
  latency?: Record<string, Record<string, Latency>>;
}

/** Whether a request's time counts toward its model's response times: it succeeded and the app said what it was for. */
export const timesRequest = (e: Pick<UsageEvent, "status" | "task">): boolean => e.status < 400 && !!e.task;

/**
 * Parts of a scan the web app times, from its own point of view (so they include the network and,
 * for the included AI, the proxy): reading the cover or typed title ("identify", full guides), the
 * research and writing after the confirm step ("guide"), a whole quick check ("quick"), and answering
 * a follow-up question about a guide or quick check ("followup", at the stop it was made at).
 */
export const SCAN_PHASES = ["identify", "guide", "quick", "followup"] as const;
export type ScanPhase = (typeof SCAN_PHASES)[number];
export const SCAN_OUTCOMES = ["ok", "error", "cancelled"] as const;
export type ScanOutcome = (typeof SCAN_OUTCOMES)[number];
/** Whose AI did the work: the site's (included AI) or the person's own key. */
export type ScanVia = "included" | "own";

/** One timed part of a scan. Nothing about the person or what they scanned. */
export interface ScanTiming {
  at: string;
  phase: ScanPhase;
  level: ScanLevel;
  via: ScanVia;
  provider: "anthropic" | "openai" | "gemini";
  outcome: ScanOutcome;
  durationMs: number;
}

/** Key of a ScanDaily entry. */
export const scanKey = (t: Pick<ScanTiming, "phase" | "level" | "via" | "provider">) => `${t.phase}|${t.level}|${t.via}|${t.provider}`;

export interface ScanStats {
  ok: number;
  error: number;
  cancelled: number;
  /** Times of the parts that finished ("ok"). */
  latency: Latency;
}

/** A day's scan timings, by scanKey. */
export interface ScanDaily {
  day: string;
  phases: Record<string, ScanStats>;
}

export const FEEDBACK_REASONS = ["wrong_title", "missed", "inaccurate", "slow", "other"] as const;
export type FeedbackReason = (typeof FEEDBACK_REASONS)[number];

/**
 * Someone's thumbs up or down on a guide, with optional reasons and a comment. One per person per
 * guide (sending again changes it). Anonymous: it records whether they were signed in and whether the
 * guide was their own, not who they are. Kept FEEDBACK_RETENTION_DAYS, then deleted by a TTL policy.
 */
export interface Feedback {
  guideId: string;
  rating: "up" | "down";
  reasons: FeedbackReason[];
  comment: string;
  /** Copied from the guide, so the feedback still makes sense after the guide expires. */
  title: string;
  mediaType: string;
  kind?: "quick";
  level?: ScanLevel;
  model: string;
  signedIn: boolean;
  /** The person made the guide (else they opened someone's link). */
  own: boolean;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export const FEEDBACK_RETENTION_DAYS = 180;

/** What a request adds to the per-task model health: its own request, and a failure for a model the app gave up on. */
export function healthUpdates(e: UsageEvent): { task: string; model: string; role: Attempt | null; requests: number; failure: string | null }[] {
  if (!e.task) return [];
  const out: { task: string; model: string; role: Attempt | null; requests: number; failure: string | null }[] = [
    { task: e.task, model: e.model, role: e.attempt ?? "primary", requests: 1, failure: e.status >= 400 ? `HTTP ${e.status}` : null },
  ];
  if (e.priorFailure) out.push({ task: e.task, model: e.priorFailure.model, role: null, requests: 0, failure: e.priorFailure.reason });
  return out;
}

/** Whether a finished request had no estimated cost although it succeeded (no price, or no token counts). */
export const isUnpriced = (e: Pick<UsageEvent, "costUsd" | "status">) => e.costUsd === null && e.status < 400;

export type Reservation =
  | {
      ok: true;
      used: number;
      /** Follow-up questions left for the guide after this one; null when there's no limit (or it isn't one). */
      followUpsLeft: number | null;
    }
  | { ok: false; reason: "not_allowed" | "daily_limit" | "daily_spend" | "monthly_spend" | "followup_limit"; used: number };

/** What reserveRequest checks a person against. */
export interface Limits {
  isAdmin: boolean;
  /** Requests per day; 0 means no limit. */
  limit: number;
  /** USD per day and per month; 0 means no limit. */
  dailySpendUsd: number;
  monthlySpendUsd: number;
  now: Date;
  /**
   * A follow-up question about a guide (its key hashed, see followUpKey): checked against the
   * per-guide limit (-1 for none) and counted. Only a question's first request carries it, so the
   * fallbacks tried for the same question don't count again.
   */
  followUp?: { guide: string; perGuide: number };
}

export interface LoginProfile {
  email: string;
  uid: string;
  displayName: string | null;
  photoURL: string | null;
}

/**
 * A finished guide, saved so its owner can find it again and share it by a short link. Kept for
 * GUIDE_RETENTION_DAYS, then hidden from everyone and deleted (by a Firestore TTL policy).
 */
export interface SavedGuide {
  /** Random, unguessable key. Anyone holding it can open the guide: that is how sharing works. */
  id: string;
  /** Who may list and delete it: "user:<email>" (signed in) or "guest:<sha-256 of the device key>". */
  owner: string;
  title: string;
  creator: string;
  mediaType: string;
  year: string;
  /** The share payload ({ report, model, generatedAt }) as JSON text. The web app validates it before showing it. */
  payload: string;
  /** "quick" for a quick check from fast mode; absent for a full guide. */
  kind?: "quick";
  /** The slider stop it was made at (1 to 4); absent for guides saved before it was recorded. */
  level?: ScanLevel;
  createdAt: string;
  expiresAt: string;
}

/**
 * Someone else's guide in a person's history: added when they open its link, so they can find it
 * again. It points at the guide and copies what the list shows; it lasts as long as the guide does,
 * and goes when the guide's owner deletes it. Removing it never touches the guide.
 */
export interface GuideRef {
  /** Whose history it is in (same form as SavedGuide.owner). */
  owner: string;
  guideId: string;
  title: string;
  creator: string;
  mediaType: string;
  year: string;
  /** When the guide was made. */
  createdAt: string;
  /** When this person first opened it. */
  addedAt: string;
  /** The guide's own expiry. */
  expiresAt: string;
  /** "quick" for a quick check from fast mode; absent for a full guide. */
  kind?: "quick";
  /** The slider stop it was made at (1 to 4); absent for guides saved before it was recorded. */
  level?: ScanLevel;
}

/** One line of a history list: everything but the guide itself. */
export interface GuideSummary {
  id: string;
  title: string;
  creator: string;
  mediaType: string;
  year: string;
  createdAt: string;
  expiresAt: string;
  /** When it joined this list: saved (own guides) or first opened (shared ones). */
  addedAt: string;
  /** Someone else's guide, opened from their link. */
  shared: boolean;
  /** "quick" for a quick check from fast mode; absent for a full guide. */
  kind?: "quick";
  /** The slider stop it was made at (1 to 4); absent for guides saved before it was recorded. */
  level?: ScanLevel;
}

/**
 * A background scan's state (scans.ts, scanWorker.ts). Queued until the worker picks it up; a full
 * guide then researches and writes, a quick check checks; both end saving the guide. Done, failed and
 * cancelled are final.
 */
export const SCAN_STATUSES = ["queued", "researching", "writing", "checking", "saving", "done", "failed", "cancelled"] as const;
export type ScanStatus = (typeof SCAN_STATUSES)[number];
/** Statuses of a scan that the worker is running. */
export const RUNNING_STATUSES: ReadonlySet<ScanStatus> = new Set(["researching", "writing", "checking", "saving"]);
export const isActiveStatus = (s: ScanStatus) => s === "queued" || RUNNING_STATUSES.has(s);

/**
 * What a background scan works from. Never a photo: the page reads the cover first and sends what it
 * found. Kept only while the scan runs (and, after it fails, what's needed to try again).
 */
export interface ScanInput {
  /** The work, as the confirm step left it (full guides) or as the page read it from the cover (quick checks). */
  identification?: Identification;
  /** Catalog records for a book, from the confirm step. */
  catalog?: CatalogRecord[];
  /** The person's own review instructions from /prompt, if they changed them (full guides). */
  reviewPrompt?: string;
  /** A quick check of a typed title, which the worker identifies itself. */
  typedQuery?: string;
}

export interface ScanJob {
  /** Random, unguessable key; only its owner can read it through the API. */
  id: string;
  /** Who started it, as SavedGuide.owner ("user:<email>"): only signed-in people use the included AI. */
  owner: string;
  email: string;
  level: ScanLevel;
  status: ScanStatus;
  /** What History shows for it while it runs or after it failed; the guide's own once done. */
  title: string;
  creator: string;
  mediaType: string;
  year: string;
  input: ScanInput | null;
  /** The included AI's provider when it started, for the scan timings. */
  provider: ProviderId;
  /** The saved guide, once done. */
  guideId: string | null;
  /** Why it failed, in words for the person. */
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  updatedAt: string;
  finishedAt: string | null;
  /** When the record goes (a Firestore TTL policy deletes it). */
  expiresAt: string;
}

/** How long finished scan records are kept: failed ones (so History can offer Try again), cancelled ones. */
export const SCAN_FAILED_RETENTION_DAYS = 7;
export const SCAN_CANCELLED_RETENTION_DAYS = 1;
/** A queued or running scan's record goes after this anyway (the worker gives up long before). */
export const SCAN_ACTIVE_RETENTION_DAYS = 1;

/** One counter of a rate limit: at most `limit` hits per UTC day for `key`. */
export interface Quota {
  key: string;
  limit: number;
}

export interface Store {
  recordLogin(profile: LoginProfile, now: Date): Promise<Member>;
  getMember(email: string): Promise<Member | null>;
  listMembers(): Promise<Member[]>;
  setAllowed(email: string, allowed: boolean, by: string, now: Date): Promise<Member>;
  /** Makes someone a canary tester, or not (see features.ts). */
  setCanary(email: string, canary: boolean, by: string, now: Date): Promise<Member>;
  /** Remembers the slider stop a person last chose. */
  setLevel(email: string, level: ScanLevel): Promise<void>;
  /** Checks access, the daily limit and the spending limits, and counts the request if it may go ahead. */
  reserveRequest(email: string, opts: Limits): Promise<Reservation>;
  recordUsage(event: UsageEvent): Promise<void>;
  getSettings(defaults: AppSettings): Promise<AppSettings>;
  saveSettings(settings: AppSettings): Promise<void>;
  /** Daily totals from `sinceDay` (YYYY-MM-DD) onward, oldest first, plus the latest events. */
  usageReport(sinceDay: string, recentLimit: number): Promise<{ days: DailyUsage[]; recent: UsageEvent[] }>;

  /** Counts one hit against every quota, if all of them still have room today. */
  takeQuota(quotas: Quota[], now: Date): Promise<boolean>;
  saveGuide(guide: SavedGuide): Promise<void>;
  /** The guide, expired or not (callers check expiresAt). */
  getGuide(id: string): Promise<SavedGuide | null>;
  /** The owner's history: their guides and the shared ones they opened, unexpired, newest first. */
  listGuides(owner: string, now: Date, limit: number): Promise<GuideSummary[]>;
  /** Adds a shared guide to someone's history; false if it was already there. */
  addRef(ref: GuideRef): Promise<boolean>;
  hasRef(owner: string, guideId: string): Promise<boolean>;
  /**
   * Takes a guide out of `owner`'s history: their own guide is deleted (and so leaves the history
   * of everyone who opened it); a shared one is only removed from their list. False if it isn't there.
   */
  deleteGuide(id: string, owner: string): Promise<boolean>;
  /** Moves a whole history from one owner to another (a guest's, into the account they sign in to). */
  moveGuides(from: string, to: string): Promise<number>;

  /** Adds one timed part of a scan to its day's totals. */
  recordScan(t: ScanTiming): Promise<void>;
  /** Daily scan timings from `sinceDay` (YYYY-MM-DD) onward, oldest first. */
  scanReport(sinceDay: string): Promise<ScanDaily[]>;

  /** Background scans (see scans.ts). */
  createScan(job: ScanJob): Promise<void>;
  getScan(id: string): Promise<ScanJob | null>;
  /** The owner's scan records, any status, unexpired or not (callers check). */
  listScans(owner: string): Promise<ScanJob[]>;
  /**
   * Changes a scan atomically: `change` sees its current state and returns the fields to change, or
   * null to leave it. Returns the scan as changed, or null if it's missing or `change` returned null.
   */
  updateScan(id: string, change: (job: ScanJob) => Partial<ScanJob> | null): Promise<ScanJob | null>;
  deleteScan(id: string): Promise<void>;
  /** The scan that made a guide, if its record is still there. */
  findScanByGuide(guideId: string): Promise<ScanJob | null>;
  /** Calls `onChange` with the scan whenever it changes (null once deleted); returns a function that stops. */
  watchScan(id: string, onChange: (job: ScanJob | null) => void): () => void;
  /** One person's feedback on one guide, by a key made from both (see feedback in guides.ts). */
  getFeedback(key: string): Promise<Feedback | null>;
  saveFeedback(key: string, f: Feedback): Promise<void>;
  /** Feedback given or changed since `since` (ISO time), newest first. */
  listFeedback(since: string, limit: number): Promise<Feedback[]>;
}

export const GUIDE_RETENTION_DAYS = 30;

/** `{ kind: "quick" }` for a quick check, else nothing (Firestore refuses undefined fields). */
export const kindField = (kind: unknown): { kind?: "quick" } => (kind === "quick" ? { kind } : {});

/** The scan page's slider stops: 1 and 2 are quick checks, 3 and 4 full guides (see routing.ts). */
export const SCAN_LEVELS = [1, 2, 3, 4] as const;
export type ScanLevel = (typeof SCAN_LEVELS)[number];
export const isScanLevel = (v: unknown): v is ScanLevel => (SCAN_LEVELS as readonly unknown[]).includes(v);

/** `{ level }` for a valid slider stop, else nothing (Firestore refuses undefined fields). */
export const levelField = (level: unknown): { level?: ScanLevel } => (isScanLevel(level) ? { level } : {});

export function summarize(g: Omit<SavedGuide, "owner" | "payload">): GuideSummary {
  const { id, title, creator, mediaType, year, createdAt, expiresAt } = g;
  return { id, title, creator, mediaType, year, createdAt, expiresAt, addedAt: createdAt, shared: false, ...kindField(g.kind), ...levelField(g.level) };
}

export function summarizeRef(r: GuideRef): GuideSummary {
  const { guideId, title, creator, mediaType, year, createdAt, addedAt, expiresAt } = r;
  return { id: guideId, title, creator, mediaType, year, createdAt, expiresAt, addedAt, shared: true, ...kindField(r.kind), ...levelField(r.level) };
}

/** A history list: unexpired, one line per guide (own beats shared), newest first. */
export function mergeHistory(own: GuideSummary[], shared: GuideSummary[], now: Date, limit: number): GuideSummary[] {
  const at = now.toISOString();
  const ownIds = new Set(own.map((g) => g.id));
  return [...own, ...shared.filter((g) => !ownIds.has(g.id))]
    .filter((g) => g.expiresAt > at)
    .sort((a, b) => b.addedAt.localeCompare(a.addedAt))
    .slice(0, limit);
}

export const dayOf = (d: Date): string => d.toISOString().slice(0, 10);
export const monthOf = (d: Date): string => d.toISOString().slice(0, 7);

export function newMember(email: string): Member {
  return {
    email,
    uid: null,
    displayName: null,
    photoURL: null,
    allowed: false,
    allowedChangedBy: null,
    allowedChangedAt: null,
    firstLoginAt: null,
    lastLoginAt: null,
    loginCount: 0,
    requests: 0,
    costUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    searches: 0,
    lastUsedAt: null,
    usageDay: null,
    usageDayRequests: 0,
    spendDay: null,
    spendDayUsd: 0,
    spendMonth: null,
    spendMonthUsd: 0,
    level: null,
    canary: false,
    canaryChangedBy: null,
    canaryChangedAt: null,
    followUps: {},
  };
}

/** Fills in fields missing from older or partial documents. */
export function normalizeMember(email: string, data: Partial<Member> | undefined): Member {
  return { ...newMember(email), ...(data ?? {}), email };
}

export function usedToday(member: Member | null, now: Date): number {
  return member && member.usageDay === dayOf(now) ? member.usageDayRequests : 0;
}

/** Estimated USD a person has spent today and this month (UTC). */
export function spent(member: Member | null, now: Date): { day: number; month: number } {
  return {
    day: member && member.spendDay === dayOf(now) ? member.spendDayUsd : 0,
    month: member && member.spendMonth === monthOf(now) ? member.spendMonthUsd : 0,
  };
}

/**
 * A member's spending after one more request's cost, starting afresh on a new day or month. Costs
 * are known only once a request finishes, so the request that crosses a limit still completes.
 */
export function addSpend(member: Member, costUsd: number, at: Date): Pick<Member, "spendDay" | "spendDayUsd" | "spendMonth" | "spendMonthUsd"> {
  const s = spent(member, at);
  return { spendDay: dayOf(at), spendDayUsd: s.day + costUsd, spendMonth: monthOf(at), spendMonthUsd: s.month + costUsd };
}

/**
 * What a finished request adds to its person's spending: its estimated cost, or for a successful
 * request with no price, UNPRICED_REQUEST_USD, so that a model without a price still counts.
 */
export function spendFor(e: Pick<UsageEvent, "costUsd" | "status">): number {
  return e.costUsd ?? (e.status < 400 ? UNPRICED_REQUEST_USD : 0);
}

/** Follow-up questions a member has asked about a guide (by followUpKey) in the last FOLLOW_UP_RETENTION_DAYS. */
export function followUpsAsked(member: Member | null, guide: string, now: Date): number {
  const entry = member?.followUps?.[guide];
  return entry && Date.parse(entry.at) > now.getTime() - FOLLOW_UP_RETENTION_DAYS * 86_400_000 ? entry.count : 0;
}

/**
 * A member's follow-up counts with one more question about `guide`, without entries older than
 * FOLLOW_UP_RETENTION_DAYS and keeping at most MAX_FOLLOW_UP_GUIDES guides (the most recent).
 */
export function addFollowUp(member: Member | null, guide: string, now: Date): Member["followUps"] {
  const cutoff = now.getTime() - FOLLOW_UP_RETENTION_DAYS * 86_400_000;
  const kept = Object.entries(member?.followUps ?? {})
    .filter(([k, v]) => k !== guide && Date.parse(v.at) > cutoff)
    .sort((a, b) => b[1].at.localeCompare(a[1].at))
    .slice(0, MAX_FOLLOW_UP_GUIDES - 1);
  return { ...Object.fromEntries(kept), [guide]: { count: followUpsAsked(member, guide, now) + 1, at: now.toISOString() } };
}

/** The decision reserveRequest makes, shared by both stores. Admins are never limited. */
export function decideReservation(member: Member | null, opts: Limits): Reservation {
  const used = usedToday(member, opts.now);
  if (opts.isAdmin) return { ok: true, used: used + 1, followUpsLeft: null };
  if (!member?.allowed) return { ok: false, reason: "not_allowed", used };
  if (opts.limit > 0 && used >= opts.limit) return { ok: false, reason: "daily_limit", used };
  const s = spent(member, opts.now);
  if (opts.monthlySpendUsd > 0 && s.month >= opts.monthlySpendUsd) return { ok: false, reason: "monthly_spend", used };
  if (opts.dailySpendUsd > 0 && s.day >= opts.dailySpendUsd) return { ok: false, reason: "daily_spend", used };
  let followUpsLeft: number | null = null;
  if (opts.followUp && opts.followUp.perGuide >= 0) {
    const asked = followUpsAsked(member, opts.followUp.guide, opts.now);
    if (asked >= opts.followUp.perGuide) return { ok: false, reason: "followup_limit", used };
    followUpsLeft = opts.followUp.perGuide - asked - 1;
  }
  return { ok: true, used: used + 1, followUpsLeft };
}

/** The member fields a granted reservation changes: today's request count, and the guide's follow-up count. */
export function reservationFields(member: Member | null, opts: Limits, used: number): Partial<Member> {
  return {
    usageDay: dayOf(opts.now),
    usageDayRequests: used,
    ...(opts.followUp && !opts.isAdmin ? { followUps: addFollowUp(member, opts.followUp.guide, opts.now) } : {}),
  };
}

export function emptyDay(day: string): DailyUsage {
  return { day, requests: 0, errors: 0, inputTokens: 0, outputTokens: 0, searches: 0, costUsd: 0, unpricedRequests: 0, byModel: {}, byUser: {} };
}

/** In-memory store for unit tests and as a reference for the Firestore one. */
export class MemoryStore implements Store {
  members = new Map<string, Member>();
  events: UsageEvent[] = [];
  days = new Map<string, DailyUsage>();
  settings: AppSettings | null = null;
  guides = new Map<string, SavedGuide>();
  /** Keyed by `${owner}|${guideId}`. */
  refs = new Map<string, GuideRef>();
  quotas = new Map<string, number>();
  scanDays = new Map<string, ScanDaily>();
  feedback = new Map<string, Feedback>();
  scans = new Map<string, ScanJob>();
  private scanWatchers = new Map<string, Set<(job: ScanJob | null) => void>>();

  async recordLogin(p: LoginProfile, now: Date): Promise<Member> {
    const m = this.members.get(p.email) ?? newMember(p.email);
    const at = now.toISOString();
    const next = { ...m, uid: p.uid, displayName: p.displayName, photoURL: p.photoURL, firstLoginAt: m.firstLoginAt ?? at, lastLoginAt: at, loginCount: m.loginCount + 1 };
    this.members.set(p.email, next);
    return next;
  }

  async getMember(email: string) {
    return this.members.get(email) ?? null;
  }

  async listMembers() {
    return [...this.members.values()];
  }

  async setAllowed(email: string, allowed: boolean, by: string, now: Date) {
    const m = this.members.get(email) ?? newMember(email);
    const next = { ...m, allowed, allowedChangedBy: by, allowedChangedAt: now.toISOString() };
    this.members.set(email, next);
    return next;
  }

  async setCanary(email: string, canary: boolean, by: string, now: Date) {
    const m = this.members.get(email) ?? newMember(email);
    const next = { ...m, canary, canaryChangedBy: by, canaryChangedAt: now.toISOString() };
    this.members.set(email, next);
    return next;
  }

  async setLevel(email: string, level: ScanLevel) {
    this.members.set(email, { ...(this.members.get(email) ?? newMember(email)), level });
  }

  async reserveRequest(email: string, opts: Limits) {
    const m = this.members.get(email) ?? null;
    const r = decideReservation(m, opts);
    if (r.ok) this.members.set(email, { ...(m ?? newMember(email)), ...reservationFields(m, opts, r.used) });
    return r;
  }

  async recordUsage(e: UsageEvent) {
    this.events.push(e);
    const m = this.members.get(e.email) ?? newMember(e.email);
    this.members.set(e.email, {
      ...m,
      requests: m.requests + 1,
      costUsd: m.costUsd + (e.costUsd ?? 0),
      inputTokens: m.inputTokens + e.inputTokens,
      outputTokens: m.outputTokens + e.outputTokens,
      searches: m.searches + e.searches,
      lastUsedAt: e.at,
      ...addSpend(m, spendFor(e), new Date(e.at)),
    });
    const day = this.days.get(e.at.slice(0, 10)) ?? emptyDay(e.at.slice(0, 10));
    const model = day.byModel[e.model] ?? { requests: 0, costUsd: 0, inputTokens: 0, outputTokens: 0, searches: 0 };
    day.byModel[e.model] = {
      requests: model.requests + 1,
      costUsd: model.costUsd + (e.costUsd ?? 0),
      inputTokens: model.inputTokens + e.inputTokens,
      outputTokens: model.outputTokens + e.outputTokens,
      searches: model.searches + e.searches,
      unpricedRequests: (model.unpricedRequests ?? 0) + (isUnpriced(e) ? 1 : 0),
    };
    for (const h of healthUpdates(e)) {
      const byTask = (day.byTask ??= {});
      const models = (byTask[h.task] ??= {});
      const prev = models[h.model] ?? { role: h.role ?? "primary", requests: 0, failures: 0, lastError: null, lastFailureAt: null };
      models[h.model] = {
        role: h.role ?? prev.role,
        requests: prev.requests + h.requests,
        failures: prev.failures + (h.failure ? 1 : 0),
        lastError: h.failure ?? prev.lastError,
        lastFailureAt: h.failure ? e.at : prev.lastFailureAt,
      };
    }
    if (timesRequest(e)) {
      const models = ((day.latency ??= {})[e.task!] ??= {});
      models[e.model] = addTime(models[e.model] ?? emptyLatency(), e.durationMs);
    }
    const user = day.byUser[e.email] ?? { requests: 0, costUsd: 0 };
    day.byUser[e.email] = { requests: user.requests + 1, costUsd: user.costUsd + (e.costUsd ?? 0) };
    day.requests++;
    if (e.status >= 400) day.errors++;
    day.inputTokens += e.inputTokens;
    day.outputTokens += e.outputTokens;
    day.searches += e.searches;
    day.costUsd += e.costUsd ?? 0;
    if (isUnpriced(e)) day.unpricedRequests++;
    this.days.set(day.day, day);
  }

  async getSettings(defaults: AppSettings) {
    return this.settings ?? defaults;
  }

  async saveSettings(s: AppSettings) {
    this.settings = s;
  }

  async usageReport(sinceDay: string, recentLimit: number) {
    return {
      days: [...this.days.values()].filter((d) => d.day >= sinceDay).sort((a, b) => a.day.localeCompare(b.day)),
      recent: [...this.events].sort((a, b) => b.at.localeCompare(a.at)).slice(0, recentLimit),
    };
  }

  async takeQuota(quotas: Quota[], now: Date) {
    const keys = quotas.map((q) => `${q.key}:${dayOf(now)}`);
    if (quotas.some((q, i) => (this.quotas.get(keys[i]!) ?? 0) >= q.limit)) return false;
    for (const k of keys) this.quotas.set(k, (this.quotas.get(k) ?? 0) + 1);
    return true;
  }

  async saveGuide(g: SavedGuide) {
    this.guides.set(g.id, g);
  }

  async getGuide(id: string) {
    return this.guides.get(id) ?? null;
  }

  async listGuides(owner: string, now: Date, limit: number) {
    const own = [...this.guides.values()].filter((g) => g.owner === owner).map(summarize);
    const shared = [...this.refs.values()].filter((r) => r.owner === owner).map(summarizeRef);
    return mergeHistory(own, shared, now, limit);
  }

  async addRef(ref: GuideRef) {
    const key = `${ref.owner}|${ref.guideId}`;
    if (this.refs.has(key)) return false;
    this.refs.set(key, ref);
    return true;
  }

  async hasRef(owner: string, guideId: string) {
    return this.refs.has(`${owner}|${guideId}`);
  }

  async deleteGuide(id: string, owner: string) {
    if (this.guides.get(id)?.owner === owner) {
      this.guides.delete(id);
      for (const [k, r] of this.refs) if (r.guideId === id) this.refs.delete(k);
      return true;
    }
    return this.refs.delete(`${owner}|${id}`);
  }

  async moveGuides(from: string, to: string) {
    let n = 0;
    for (const g of this.guides.values()) {
      if (g.owner === from) {
        this.guides.set(g.id, { ...g, owner: to });
        n++;
      }
    }
    for (const [k, r] of this.refs) {
      if (r.owner !== from) continue;
      this.refs.delete(k);
      // Not if it's now their own guide, or already in their list.
      if (this.guides.get(r.guideId)?.owner !== to && !this.refs.has(`${to}|${r.guideId}`)) {
        this.refs.set(`${to}|${r.guideId}`, { ...r, owner: to });
      }
      n++;
    }
    return n;
  }

  async recordScan(t: ScanTiming) {
    const day = t.at.slice(0, 10);
    const d = this.scanDays.get(day) ?? { day, phases: {} };
    const k = scanKey(t);
    const prev = d.phases[k] ?? { ok: 0, error: 0, cancelled: 0, latency: emptyLatency() };
    d.phases[k] = { ...prev, [t.outcome]: prev[t.outcome] + 1, latency: t.outcome === "ok" ? addTime(prev.latency, t.durationMs) : prev.latency };
    this.scanDays.set(day, d);
  }

  async scanReport(sinceDay: string) {
    return [...this.scanDays.values()].filter((d) => d.day >= sinceDay).sort((a, b) => a.day.localeCompare(b.day));
  }

  async getFeedback(key: string) {
    return this.feedback.get(key) ?? null;
  }

  async saveFeedback(key: string, f: Feedback) {
    this.feedback.set(key, f);
  }

  async listFeedback(since: string, limit: number) {
    return [...this.feedback.values()].filter((f) => f.updatedAt >= since).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
  }

  private notifyScan(id: string) {
    const job = this.scans.get(id) ?? null;
    for (const w of this.scanWatchers.get(id) ?? []) w(job && structuredClone(job));
  }

  async createScan(job: ScanJob) {
    if (this.scans.has(job.id)) throw new Error("scan exists");
    this.scans.set(job.id, structuredClone(job));
  }

  async getScan(id: string) {
    const job = this.scans.get(id);
    return job ? structuredClone(job) : null;
  }

  async listScans(owner: string) {
    return [...this.scans.values()].filter((j) => j.owner === owner).map((j) => structuredClone(j));
  }

  async updateScan(id: string, change: (job: ScanJob) => Partial<ScanJob> | null) {
    const job = this.scans.get(id);
    if (!job) return null;
    const patch = change(structuredClone(job));
    if (!patch) return null;
    const next = { ...job, ...patch };
    this.scans.set(id, next);
    this.notifyScan(id);
    return structuredClone(next);
  }

  async deleteScan(id: string) {
    if (this.scans.delete(id)) this.notifyScan(id);
  }

  async findScanByGuide(guideId: string) {
    const job = [...this.scans.values()].find((j) => j.guideId === guideId);
    return job ? structuredClone(job) : null;
  }

  watchScan(id: string, onChange: (job: ScanJob | null) => void) {
    const set = this.scanWatchers.get(id) ?? new Set();
    set.add(onChange);
    this.scanWatchers.set(id, set);
    return () => void set.delete(onChange);
  }
}
