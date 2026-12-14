import { describe, expect, it } from "vitest";
import { addTime, bucketOf, emptyLatency, LATENCY_BOUNDS_MS, mergeLatency, quantile, summarizeLatency } from "./latency.js";

const of = (...ms: number[]) => ms.reduce(addTime, emptyLatency());

describe("latency histograms", () => {
  it("puts each time in the bucket below its bound", () => {
    expect(bucketOf(0)).toBe(0);
    expect(bucketOf(999)).toBe(0);
    expect(bucketOf(1000)).toBe(1);
    expect(bucketOf(299_999)).toBe(LATENCY_BOUNDS_MS.length - 1);
    expect(bucketOf(300_000)).toBe(LATENCY_BOUNDS_MS.length);
  });

  it("estimates the median and 90th percentile within a bucket's range", () => {
    // Ten times between 20 and 30 s, one slow one.
    const l = of(21_000, 22_000, 23_000, 24_000, 25_000, 26_000, 27_000, 28_000, 29_000, 29_500, 100_000);
    const s = summarizeLatency(l)!;
    expect(s.count).toBe(11);
    expect(s.medianMs).toBeGreaterThanOrEqual(20_000);
    expect(s.medianMs).toBeLessThan(30_000);
    expect(s.p90Ms).toBeGreaterThanOrEqual(20_000);
    expect(s.p90Ms).toBeLessThanOrEqual(30_000);
    expect(s.meanMs).toBe(Math.round(l.totalMs / 11));
    expect(s.overMaxMs).toBe(false);
  });

  it("reports times past the last bound as that bound", () => {
    const l = of(400_000, 500_000);
    expect(quantile(l, 0.5)).toBe(300_000);
    expect(summarizeLatency(l)!.overMaxMs).toBe(true);
  });

  it("adds days together", () => {
    const merged = mergeLatency(of(1500), { count: 2, totalMs: 9000, buckets: { "3": 2 } });
    expect(merged).toEqual({ count: 3, totalMs: 10_500, buckets: { "1": 1, "3": 2 } });
    expect(summarizeLatency(emptyLatency())).toBeNull();
  });
});
