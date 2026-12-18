import { randomBytes } from "node:crypto";
import { z } from "zod";
import { Identification } from "../../web/src/lib/schema";
import { defaultSettings, limitRefusal } from "./aiProxy.js";
import type { ServerConfig } from "./config.js";
import { featureOn } from "./features.js";
import { error, identify, isResult, json, parseBody, type HttpRequest, type HttpResult, type Identity, type VerifyIdToken } from "./http.js";
import {
  decideReservation,
  isActiveStatus,
  SCAN_ACTIVE_RETENTION_DAYS,
  SCAN_CANCELLED_RETENTION_DAYS,
  type AppSettings,
  type Member,
  type ScanInput,
  type ScanJob,
  type ScanLevel,
  type ScanStatus,
  type Store,
} from "./store.js";

/**
 * Background scans: with the included AI, a scan runs on the server (scanWorker.ts), so it finishes
 * and lands in History even if the page that started it is closed. Behind the backgroundScans flag.
 *
 *   POST   /api/scans              { level, identification? , catalog?, reviewPrompt?, typedQuery? }
 *                                  start one; returns { scan }
 *   GET    /api/scans              the caller's scans that are running, failed, or done but not yet
 *                                  opened (the "New" results); returns { scans }
 *   GET    /api/scans/{key}        one of the caller's scans; returns { scan }
 *   POST   /api/scans/{key}/cancel stop it, while it's queued or (a full guide) still researching;
 *                                  409 once it's further along, since it's almost done by then
 *   POST   /api/scans/{key}/retry  { reviewPrompt? } start a failed scan again; returns the new { scan }
 *   DELETE /api/scans/{key}        dismiss a failed scan, or mark a finished one as seen
 *
 * A scan never gets the photo: for a full guide the page has already identified the work and the
 * person confirmed it; for a quick check from a photo the page reads the cover first, so the scan
 * gets what it found (or, for a typed title, that text). That input is kept only while the scan runs
 * and, if it fails, for Try again. Only the person who started a scan can see it, and only signed-in
 * people with access to the included AI can start one.
 */

export interface ScansDeps {
  config: ServerConfig;
  store: Store;
  verify: VerifyIdToken;
  now: () => Date;
}

/** Scans one person may have queued or running at once. */
export const MAX_ACTIVE_SCANS = 3;
/**
 * A scan still queued or running after this has been lost (the worker stops itself well before, at
 * WORKER_DEADLINE_MS, and its function at 9 minutes); it's reported as failed.
 */
export const STALE_AFTER_MS = 10 * 60_000;
export const STALE_MESSAGE = "This scan stopped before it finished. Try again.";

const DAY_MS = 86_400_000;
const SCAN_KEY = /^[\w-]{16}$/;
const SCAN_ACTION = /^([\w-]{16})\/(cancel|retry)$/;
const MAX_REVIEW_PROMPT_CHARS = 20_000;
const MAX_TYPED_CHARS = 200;

/** Strings the confirm step can produce, kept to sensible sizes. */
const Text = (max: number) => z.string().max(max);
const ScanIdentification = Identification.extend({
  title: Text(300).trim().min(1),
  creator: Text(300),
  year: Text(20),
  isbn: Text(20),
  notes: Text(1000),
});

/** Catalog records as the lookup function returns them (functions/src/types.ts), size-limited. */
const CatalogRecord = z.object({
  source: z.enum(["openlibrary", "googlebooks"]),
  title: Text(500),
  authors: z.array(Text(200)).max(10),
  year: z.number().int().nullable(),
  isbn: Text(20).nullable(),
  description: Text(5000).nullable(),
  subjects: z.array(Text(200)).max(30),
  pageCount: z.number().int().nullable(),
  maturityRating: Text(40).nullable(),
  coverUrl: Text(1000).nullable(),
  infoUrl: Text(1000).nullable(),
});

const StartBody = z.object({
  level: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  identification: ScanIdentification.optional(),
  catalog: z.array(CatalogRecord).max(5).optional(),
  reviewPrompt: Text(MAX_REVIEW_PROMPT_CHARS).optional(),
  typedQuery: Text(MAX_TYPED_CHARS).trim().min(1).optional(),
});

/** What the browser sees of a scan: never its owner or input. */
export interface ScanView {
  id: string;
  level: ScanLevel;
  status: ScanStatus;
  title: string;
  creator: string;
  mediaType: string;
  year: string;
  guideId: string | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** Whether it can still be cancelled (see canCancel). */
  canCancel: boolean;
  /** Whether a failed scan can be started again from what it kept. */
  canRetry: boolean;
}

const isGuide = (level: ScanLevel) => level >= 3;

/** The first status a scan runs in. */
export const firstStep = (level: ScanLevel): ScanStatus => (isGuide(level) ? "researching" : "checking");

/**
 * A scan as it stands: one queued or running for longer than STALE_AFTER_MS was lost (its worker
 * crashed or timed out) and counts as failed.
 */
export function current(job: ScanJob, now: Date): ScanJob {
  if (!isActiveStatus(job.status)) return job;
  const since = Date.parse(job.startedAt ?? job.createdAt);
  return now.getTime() - since > STALE_AFTER_MS ? { ...job, status: "failed", error: STALE_MESSAGE } : job;
}

/**
 * Whether a scan may still be cancelled: while it waits to start, and for a full guide while it
 * researches. Writing the guide is the short last part, so once it has started it's more than half
 * done and finishes; a quick check's one request takes seconds, so once it has started it finishes too.
 */
export function canCancel(job: Pick<ScanJob, "status" | "level">): boolean {
  return job.status === "queued" || (job.status === "researching" && isGuide(job.level));
}

/** What a failed scan keeps for Try again: the work and its catalog records, or the typed title. */
export function retryInput(input: ScanInput | null): ScanInput | null {
  if (!input) return null;
  if (input.identification) return { identification: input.identification, ...(input.catalog ? { catalog: input.catalog } : {}) };
  return input.typedQuery ? { typedQuery: input.typedQuery } : null;
}

export function scanView(job: ScanJob, now: Date): ScanView {
  const j = current(job, now);
  return {
    id: j.id,
    level: j.level,
    status: j.status,
    title: j.title,
    creator: j.creator,
    mediaType: j.mediaType,
    year: j.year,
    guideId: j.guideId,
    error: j.error,
    createdAt: j.createdAt,
    startedAt: j.startedAt,
    finishedAt: j.finishedAt,
    canCancel: canCancel(j),
    canRetry: j.status === "failed" && !!retryInput(j.input),
  };
}

const ownerOf = (who: Identity) => `user:${who.email}`;

export async function handleScans(req: HttpRequest, path: string, deps: ScansDeps): Promise<HttpResult> {
  const now = deps.now();
  const rest = path.slice("/scans".length).replace(/^\//, "");
  const who = await identify(req.headers, deps.verify, deps.config);
  if (isResult(who)) return who;
  const owner = ownerOf(who);

  if (rest === "") {
    if (req.method === "POST") {
      const parsed = StartBody.safeParse(parseBody(req));
      if (!parsed.success) return error(400, "bad_request", "Send { level } with what to scan.");
      const { level, identification, catalog, reviewPrompt, typedQuery } = parsed.data;
      // A full guide starts from the confirmed work; a quick check from what the page read or what was typed.
      if (isGuide(level) ? !identification || typedQuery : !identification === !typedQuery) {
        return error(400, "bad_request", isGuide(level) ? "A full guide needs the confirmed title." : "Send the identified work or a typed title.");
      }
      const input: ScanInput = {
        ...(identification ? { identification } : {}),
        ...(catalog?.length && isGuide(level) ? { catalog } : {}),
        ...(reviewPrompt?.trim() && isGuide(level) ? { reviewPrompt } : {}),
        ...(typedQuery ? { typedQuery } : {}),
      };
      return start(who, level, input, deps, now);
    }
    if (req.method === "GET") {
      const scans = (await deps.store.listScans(owner))
        .map((j) => current(j, now))
        .filter((j) => j.status !== "cancelled" && j.expiresAt > now.toISOString())
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((j) => scanView(j, now));
      return json(200, { scans });
    }
    return error(405, "method_not_allowed", "Use GET or POST.");
  }

  const action = SCAN_ACTION.exec(rest);
  const id = action ? action[1]! : rest;
  if (!SCAN_KEY.test(id)) return error(404, "not_found", "Not found.");
  const stored = await deps.store.getScan(id);
  // Someone else's scan answers as if it didn't exist.
  if (!stored || stored.owner !== owner || stored.expiresAt <= now.toISOString()) return error(404, "not_found", "No such scan.");
  const job = current(stored, now);

  if (!action) {
    if (req.method === "GET") return json(200, { scan: scanView(job, now) });
    if (req.method === "DELETE") {
      if (isActiveStatus(job.status)) return error(409, "conflict", "This scan is still running. Cancel it instead.");
      await deps.store.deleteScan(id);
      return json(200, { deleted: true });
    }
    return error(405, "method_not_allowed", "Use GET or DELETE.");
  }

  if (req.method !== "POST") return error(405, "method_not_allowed", "Use POST.");

  if (action[2] === "cancel") {
    const at = now.toISOString();
    const cancelled = await deps.store.updateScan(id, (j) =>
      canCancel(current(j, now))
        ? { status: "cancelled", input: null, finishedAt: at, updatedAt: at, expiresAt: new Date(now.getTime() + SCAN_CANCELLED_RETENTION_DAYS * DAY_MS).toISOString() }
        : null,
    );
    if (!cancelled) {
      const latest = (await deps.store.getScan(id)) ?? job;
      return json(409, { error: { type: "conflict", code: "conflict", message: "It's almost done, so it will finish." }, scan: scanView(latest, now) }, { "x-cms-error": "conflict" });
    }
    await recordTiming(deps.store, cancelled, "cancelled", now);
    return json(200, { scan: scanView(cancelled, now) });
  }

  // retry
  if (job.status !== "failed") return error(409, "conflict", "Only a scan that failed can be tried again.");
  const kept = retryInput(job.input);
  if (!kept) return error(409, "conflict", "This scan can't be tried again. Start a new scan instead.");
  const reviewPrompt = parseBody(req)?.reviewPrompt;
  const input: ScanInput = {
    ...kept,
    ...(typeof reviewPrompt === "string" && reviewPrompt.trim() && reviewPrompt.length <= MAX_REVIEW_PROMPT_CHARS && isGuide(job.level) ? { reviewPrompt } : {}),
  };
  const started = await start(who, job.level, input, deps, now);
  if (started.status === 201) await deps.store.deleteScan(id);
  return started;
}

/** Checks the person may start a scan now, then queues it; creating its record starts the worker. */
async function start(who: Identity, level: ScanLevel, input: ScanInput, deps: ScansDeps, now: Date): Promise<HttpResult> {
  const { store, config } = deps;
  const [settings, member] = await Promise.all([store.getSettings(defaultSettings(config)), who.isAdmin ? null : store.getMember(who.email)]);
  const refused = await refusal(who, member, settings, deps, now);
  if (refused) return refused;

  const owner = ownerOf(who);
  const active = (await store.listScans(owner)).map((j) => current(j, now)).filter((j) => isActiveStatus(j.status));
  if (active.length >= MAX_ACTIVE_SCANS) {
    return error(429, "rate_limited", `You already have ${MAX_ACTIVE_SCANS} scans running. Wait for one to finish, then try again.`);
  }

  const at = now.toISOString();
  const id = input.identification;
  const job: ScanJob = {
    id: randomBytes(12).toString("base64url"),
    owner,
    email: who.email,
    level,
    status: "queued",
    title: id ? id.title.trim() : (input.typedQuery ?? "").trim(),
    creator: id?.creator ?? "",
    mediaType: id?.mediaType ?? "other",
    year: id?.year ?? "",
    input,
    provider: config.provider,
    guideId: null,
    error: null,
    createdAt: at,
    startedAt: null,
    updatedAt: at,
    finishedAt: null,
    expiresAt: new Date(now.getTime() + SCAN_ACTIVE_RETENTION_DAYS * DAY_MS).toISOString(),
  };
  await store.createScan(job);
  return json(201, { scan: scanView(job, now) });
}

/** Why this person can't start a background scan now (the flag, the included AI's switch, access, limits), or null. */
async function refusal(who: Identity, member: Member | null, settings: AppSettings, deps: ScansDeps, now: Date): Promise<HttpResult | null> {
  if (!featureOn(settings.features.backgroundScans, { signedIn: true, isAdmin: who.isAdmin, canary: !!member?.canary })) {
    return error(403, "feature_off", "Background scans aren't available on your account right now.");
  }
  if (!deps.config.managedAiEnabled) return error(503, "not_configured", "The included AI isn't set up yet. Use your own API key for now.");
  if (!settings.includedAiEnabled) return error(503, "switched_off", "An admin has switched the included AI off for now. Use your own API key in AI settings.");
  // The same check each of the scan's AI requests makes (without counting one), so a scan that would
  // be refused at its first request is refused here, before it's queued.
  const r = decideReservation(member, {
    isAdmin: who.isAdmin,
    limit: settings.dailyRequestLimit,
    dailySpendUsd: settings.dailySpendLimitUsd,
    monthlySpendUsd: settings.monthlySpendLimitUsd,
    now,
  });
  return r.ok ? null : limitRefusal(r.reason, settings);
}

/** Adds a finished background scan to the scan timings, from when it was started to `now`. */
export async function recordTiming(store: Store, job: ScanJob, outcome: "ok" | "error" | "cancelled", now: Date): Promise<void> {
  try {
    await store.recordScan({
      at: now.toISOString(),
      phase: isGuide(job.level) ? "guide" : "quick",
      level: job.level,
      via: "included",
      provider: job.provider,
      outcome,
      durationMs: Math.max(0, now.getTime() - Date.parse(job.createdAt)),
    });
  } catch {
    // Timings never get in the way of a scan.
  }
}
