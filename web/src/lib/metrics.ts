import { track } from "./analytics";
import type { ProviderId } from "./providers";
import type { Level } from "./routing";
import { ownerHeaders } from "./saved";

/**
 * How long the parts of a scan take, as people experience them (network and, for the included AI, the
 * proxy included). Sent for every scan, own key or included AI, to POST /api/metrics/scan, which adds
 * it to daily totals for the admin page's Performance tab: only these fields, nothing about the person
 * or what they scanned. A failure to send is ignored.
 */

/** "followup": answering a follow-up question about a guide or quick check, at the stop it was made at. */
export type ScanPhase = "identify" | "guide" | "quick" | "followup";
export type ScanOutcome = "ok" | "error" | "cancelled";

export interface ScanTiming {
  phase: ScanPhase;
  level: Level;
  via: "included" | "own";
  provider: ProviderId;
  outcome: ScanOutcome;
  durationMs: number;
}

export async function reportScanTiming(t: ScanTiming, signedIn: boolean): Promise<void> {
  track("scan_step", { phase: t.phase, level: t.level, via: t.via, provider: t.provider, outcome: t.outcome, duration_sec: Math.round(t.durationMs / 1000) });
  try {
    const headers = await ownerHeaders(signedIn);
    if (!headers) return;
    await fetch("/api/metrics/scan", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ ...t, durationMs: Math.round(t.durationMs) }),
      // A cancelled scan may be followed at once by leaving the page.
      keepalive: true,
    });
  } catch {
    // Metrics never get in the way of a scan.
  }
}

/**
 * Starts a timer for one part of a scan; `done` stops it and reports it once, with how it ended.
 * Given `after` (saving the guide), it sends the report once that has settled, so the guide's own
 * save goes first.
 */
export function startTiming(
  base: Omit<ScanTiming, "outcome" | "durationMs">,
  signedIn: boolean,
): (outcome: ScanOutcome, after?: Promise<unknown>) => void {
  const started = performance.now();
  let reported = false;
  return (outcome, after) => {
    if (reported) return;
    reported = true;
    const timing = { ...base, outcome, durationMs: performance.now() - started };
    void Promise.allSettled([after]).then(() => reportScanTiming(timing, signedIn));
  };
}
