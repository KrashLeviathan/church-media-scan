/**
 * How long things take, kept as a histogram so daily totals can be added up (with Firestore's
 * increments) and still give a median and 90th percentile for any period. Each bucket counts the
 * times from the previous bound (inclusive) up to its own (exclusive); the last one has no upper bound.
 */

/** Upper bounds of the buckets, in ms: 1 s to 5 min, closer together where most times fall. */
export const LATENCY_BOUNDS_MS = [
  1_000, 2_000, 3_000, 5_000, 7_500, 10_000, 15_000, 20_000, 30_000, 45_000, 60_000, 90_000, 120_000, 180_000, 240_000, 300_000,
] as const;

export interface Latency {
  count: number;
  totalMs: number;
  /** Count per bucket, keyed by its index ("0" to "16") so it can be a Firestore map. */
  buckets: Record<string, number>;
}

export interface LatencySummary {
  count: number;
  medianMs: number;
  p90Ms: number;
  meanMs: number;
  /** The slowest bucket's lower bound is all that's known about times past the last bound. */
  overMaxMs: boolean;
}

export const emptyLatency = (): Latency => ({ count: 0, totalMs: 0, buckets: {} });

/** The bucket a time falls in. */
export function bucketOf(ms: number): number {
  const i = LATENCY_BOUNDS_MS.findIndex((b) => ms < b);
  return i === -1 ? LATENCY_BOUNDS_MS.length : i;
}

export function addTime(l: Latency, ms: number): Latency {
  const b = String(bucketOf(ms));
  return { count: l.count + 1, totalMs: l.totalMs + ms, buckets: { ...l.buckets, [b]: (l.buckets[b] ?? 0) + 1 } };
}

export function mergeLatency(a: Latency, b: Partial<Latency> | undefined): Latency {
  if (!b) return a;
  const buckets = { ...a.buckets };
  for (const [k, v] of Object.entries(b.buckets ?? {})) buckets[k] = (buckets[k] ?? 0) + (Number(v) || 0);
  return { count: a.count + (Number(b.count) || 0), totalMs: a.totalMs + (Number(b.totalMs) || 0), buckets };
}

/**
 * The time below which a share `q` (0 to 1) of the times fall, estimated by assuming times are spread
 * evenly within their bucket. Past the last bound it gives that bound.
 */
export function quantile(l: Latency, q: number): number {
  if (l.count <= 0) return 0;
  const target = q * l.count;
  let seen = 0;
  for (let i = 0; i <= LATENCY_BOUNDS_MS.length; i++) {
    const n = l.buckets[String(i)] ?? 0;
    if (n > 0 && seen + n >= target) {
      const lo = i === 0 ? 0 : LATENCY_BOUNDS_MS[i - 1]!;
      if (i === LATENCY_BOUNDS_MS.length) return lo;
      const hi = LATENCY_BOUNDS_MS[i]!;
      return Math.round(lo + ((target - seen) / n) * (hi - lo));
    }
    seen += n;
  }
  return LATENCY_BOUNDS_MS.at(-1)!;
}

export function summarizeLatency(l: Latency): LatencySummary | null {
  if (l.count <= 0) return null;
  return {
    count: l.count,
    medianMs: quantile(l, 0.5),
    p90Ms: quantile(l, 0.9),
    meanMs: Math.round(l.totalMs / l.count),
    overMaxMs: (l.buckets[String(LATENCY_BOUNDS_MS.length)] ?? 0) > 0,
  };
}
