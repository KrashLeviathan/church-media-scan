import type { ServerConfig } from "./config.js";
import { caller } from "./guides.js";
import { error, isResult, json, parseBody, type HttpRequest, type HttpResult, type VerifyIdToken } from "./http.js";
import { emptyLatency, mergeLatency, summarizeLatency, type Latency, type LatencySummary } from "./latency.js";
import { TASK_IDS } from "./routing.js";
import {
  dayOf,
  FEEDBACK_REASONS,
  isScanLevel,
  SCAN_OUTCOMES,
  SCAN_PHASES,
  type Feedback,
  type FeedbackReason,
  type ScanLevel,
  type ScanPhase,
  type ScanTiming,
  type Store,
} from "./store.js";

/**
 * Performance and feedback metrics.
 *
 *   POST /api/metrics/scan   { phase, level, via, provider, outcome, durationMs } how long one part of
 *                            a scan took in the browser. Sent for every scan, own key or included AI,
 *                            so the admin page can show how long people wait. Only these fields are
 *                            kept, added to daily totals: no person, title or model.
 *
 * The admin view (GET /api/admin/metrics, in api.ts) adds those up, with the included AI's response
 * times per step and model (from the usage records) and the feedback people sent on guides.
 */

export interface MetricsDeps {
  config: ServerConfig;
  store: Store;
  verify: VerifyIdToken;
  now: () => Date;
}

/** Longest time accepted: a guide's two AI calls can each take the proxy's 5 minutes, plus the network. */
const MAX_DURATION_MS = 15 * 60_000;
const PROVIDERS = ["anthropic", "openai", "gemini"] as const;

/** Which phases each stop has: quick checks are one step, full guides identify then write; either can have follow-ups. */
const PHASE_LEVELS: Record<ScanPhase, readonly ScanLevel[]> = { quick: [1, 2], identify: [3, 4], guide: [3, 4], followup: [1, 2, 3, 4] };

export function parseScanTiming(body: Record<string, unknown> | null, at: Date): ScanTiming | string {
  const phase = body?.phase;
  const level = body?.level;
  const via = body?.via;
  const provider = body?.provider;
  const outcome = body?.outcome;
  const durationMs = body?.durationMs;
  if (!(SCAN_PHASES as readonly unknown[]).includes(phase)) return "Unknown phase.";
  if (!isScanLevel(level) || !PHASE_LEVELS[phase as ScanPhase].includes(level)) return "Unknown level for that phase.";
  if (via !== "included" && via !== "own") return "via must be included or own.";
  if (!(PROVIDERS as readonly unknown[]).includes(provider)) return "Unknown provider.";
  if (!(SCAN_OUTCOMES as readonly unknown[]).includes(outcome)) return "Unknown outcome.";
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0 || durationMs > MAX_DURATION_MS) {
    return `durationMs must be from 0 to ${MAX_DURATION_MS}.`;
  }
  return {
    at: at.toISOString(),
    phase: phase as ScanPhase,
    level,
    via,
    provider: provider as ScanTiming["provider"],
    outcome: outcome as ScanTiming["outcome"],
    durationMs: Math.round(durationMs),
  };
}

export async function handleMetrics(req: HttpRequest, path: string, deps: MetricsDeps): Promise<HttpResult> {
  if (path !== "/metrics/scan") return error(404, "not_found", "Not found.");
  if (req.method !== "POST") return error(405, "method_not_allowed", "Use POST.");
  const who = await caller(req, deps);
  if (isResult(who)) return who;
  if (!who) return error(401, "unauthenticated", "Sign in, or send this device's guest key.");
  const now = deps.now();
  const timing = parseScanTiming(parseBody(req), now);
  if (typeof timing === "string") return error(400, "bad_request", timing);
  if (!(await deps.store.takeQuota(who.quotas.scan, now))) return error(429, "rate_limited", "Too many scans timed today.");
  await deps.store.recordScan(timing);
  return json(200, { recorded: true });
}

/* ─── Admin report ───────────────────────────────────────── */

export interface ScanRow {
  phase: ScanPhase;
  level: ScanLevel;
  via: "included" | "own";
  provider: string;
  ok: number;
  error: number;
  cancelled: number;
  time: LatencySummary | null;
}

export interface MetricsResponse {
  from: string;
  to: string;
  /** Per phase, over all stops: how long people waited. */
  overall: Record<ScanPhase, { ok: number; error: number; cancelled: number; time: LatencySummary | null }>;
  /** Per stop and phase, over the period. */
  byStop: Omit<ScanRow, "via" | "provider">[];
  /** Per stop, phase, AI (included or own) and provider, over the period. */
  scans: ScanRow[];
  /** Per day: how long finished quick checks and full guides (identify plus write) took. */
  days: { day: string; quick: LatencySummary | null; guide: LatencySummary | null }[];
  /** The included AI's successful requests, per step and model, as the proxy timed them. */
  requests: { task: string; model: string; time: LatencySummary }[];
  feedback: {
    up: number;
    down: number;
    /** Per slider stop (null for guides saved before stops were recorded). */
    byLevel: { level: ScanLevel | null; up: number; down: number }[];
    reasons: { reason: FeedbackReason; count: number }[];
    /** The latest, with comments, newest first. */
    recent: Feedback[];
    /** True when the period has more feedback than was read. */
    truncated: boolean;
  };
  /** For links to the Google Cloud and Firebase consoles. */
  projectId: string | null;
}

const FEEDBACK_READ_LIMIT = 2000;
const RECENT_FEEDBACK = 50;

/** Adds up a period's metrics for the admin page. */
export async function metricsReport(deps: { config: ServerConfig; store: Store }, numDays: number, now: Date): Promise<MetricsResponse> {
  const fromDate = new Date(now.getTime() - (numDays - 1) * 86_400_000);
  const from = dayOf(fromDate);
  const [scanDays, usage, feedback] = await Promise.all([
    deps.store.scanReport(from),
    deps.store.usageReport(from, 0),
    deps.store.listFeedback(`${from}T00:00:00.000Z`, FEEDBACK_READ_LIMIT),
  ]);

  // Scans, per key over the period; and per day, quick checks and full guides.
  const totals = new Map<string, ScanRow & { latency: Latency }>();
  const byDay = new Map(scanDays.map((d) => [d.day, d]));
  const days: MetricsResponse["days"] = [];
  for (let i = numDays - 1; i >= 0; i--) {
    const day = dayOf(new Date(now.getTime() - i * 86_400_000));
    let quick = emptyLatency();
    let guide = emptyLatency();
    for (const [key, stats] of Object.entries(byDay.get(day)?.phases ?? {})) {
      const [phase, level, via, provider] = key.split("|");
      if (!(SCAN_PHASES as readonly string[]).includes(phase!) || !isScanLevel(Number(level)) || (via !== "included" && via !== "own")) continue;
      const t = totals.get(key) ?? {
        phase: phase as ScanPhase,
        level: Number(level) as ScanLevel,
        via,
        provider: provider ?? "",
        ok: 0,
        error: 0,
        cancelled: 0,
        time: null,
        latency: emptyLatency(),
      };
      totals.set(key, {
        ...t,
        ok: t.ok + (Number(stats.ok) || 0),
        error: t.error + (Number(stats.error) || 0),
        cancelled: t.cancelled + (Number(stats.cancelled) || 0),
        latency: mergeLatency(t.latency, stats.latency),
      });
      if (phase === "quick") quick = mergeLatency(quick, stats.latency);
      if (phase === "guide") guide = mergeLatency(guide, stats.latency);
    }
    days.push({ day, quick: summarizeLatency(quick), guide: summarizeLatency(guide) });
  }
  const phaseOrder = (p: ScanPhase) => SCAN_PHASES.indexOf(p);
  const scans = [...totals.values()]
    .map(({ latency, ...row }) => ({ ...row, time: summarizeLatency(latency) }))
    .sort((a, b) => a.level - b.level || phaseOrder(a.phase) - phaseOrder(b.phase) || a.via.localeCompare(b.via) || a.provider.localeCompare(b.provider));

  // The same, added up per stop and phase, and per phase.
  type Acc = { ok: number; error: number; cancelled: number; latency: Latency };
  const add = (a: Acc | undefined, r: ScanRow & { latency: Latency }): Acc => ({
    ok: (a?.ok ?? 0) + r.ok,
    error: (a?.error ?? 0) + r.error,
    cancelled: (a?.cancelled ?? 0) + r.cancelled,
    latency: mergeLatency(a?.latency ?? emptyLatency(), r.latency),
  });
  const stops = new Map<string, Acc & { phase: ScanPhase; level: ScanLevel }>();
  const phases = new Map<ScanPhase, Acc>();
  for (const r of totals.values()) {
    const key = `${r.phase}|${r.level}`;
    stops.set(key, { phase: r.phase, level: r.level, ...add(stops.get(key), r) });
    phases.set(r.phase, add(phases.get(r.phase), r));
  }
  const byStop = [...stops.values()]
    .map(({ latency, ...row }) => ({ ...row, time: summarizeLatency(latency) }))
    .sort((a, b) => a.level - b.level || phaseOrder(a.phase) - phaseOrder(b.phase));
  const overall = Object.fromEntries(
    SCAN_PHASES.map((p) => {
      const a = phases.get(p);
      return [p, { ok: a?.ok ?? 0, error: a?.error ?? 0, cancelled: a?.cancelled ?? 0, time: a ? summarizeLatency(a.latency) : null }];
    }),
  ) as MetricsResponse["overall"];

  // The included AI's response times, per step and model.
  const lat = new Map<string, { task: string; model: string; latency: Latency }>();
  for (const d of usage.days) {
    for (const [task, models] of Object.entries(d.latency ?? {})) {
      for (const [model, l] of Object.entries(models)) {
        const key = `${task}|${model}`;
        const t = lat.get(key) ?? { task, model, latency: emptyLatency() };
        lat.set(key, { ...t, latency: mergeLatency(t.latency, l) });
      }
    }
  }
  const taskOrder = (task: string) => (TASK_IDS as readonly string[]).indexOf(task);
  const requests = [...lat.values()]
    .map(({ task, model, latency }) => ({ task, model, time: summarizeLatency(latency)! }))
    .filter((r) => r.time)
    .sort((a, b) => taskOrder(a.task) - taskOrder(b.task) || b.time.count - a.time.count);

  // Feedback.
  const levels = new Map<ScanLevel | null, { level: ScanLevel | null; up: number; down: number }>();
  const reasons = new Map<FeedbackReason, number>();
  let up = 0;
  let down = 0;
  for (const f of feedback) {
    const level = f.level ?? null;
    const l = levels.get(level) ?? { level, up: 0, down: 0 };
    if (f.rating === "up") {
      up++;
      l.up++;
    } else {
      down++;
      l.down++;
      for (const r of f.reasons) reasons.set(r, (reasons.get(r) ?? 0) + 1);
    }
    levels.set(level, l);
  }

  return {
    from,
    to: dayOf(now),
    overall,
    byStop,
    scans,
    days,
    requests,
    feedback: {
      up,
      down,
      byLevel: [...levels.values()].sort((a, b) => (a.level ?? 99) - (b.level ?? 99)),
      reasons: FEEDBACK_REASONS.filter((r) => reasons.has(r)).map((reason) => ({ reason, count: reasons.get(reason)! })),
      recent: feedback.slice(0, RECENT_FEEDBACK),
      truncated: feedback.length >= FEEDBACK_READ_LIMIT,
    },
    projectId: deps.config.projectId,
  };
}
