import { createManagedClient, MANAGED_KEY_PLACEHOLDER } from "../../web/src/lib/managed";
import { ProviderError } from "../../web/src/lib/providers";
import { analyzeMedia, NotFoundError, quickCheck, type AiSettings, type GuideStep } from "../../web/src/lib/scan";
import { defaultSettings, forwardAiRequest, route, type AiCaller, type Json, type ProxyDeps } from "./aiProxy.js";
import { newSavedGuide } from "./guides.js";
import { current, firstStep, recordTiming, retryInput } from "./scans.js";
import { SCAN_FAILED_RETENTION_DAYS, type ScanStatus } from "./store.js";

/**
 * Runs one background scan (see scans.ts), started by its record being created in Firestore.
 *
 * It runs the web app's own pipeline (web/src/lib/scan.ts): the same prompts, schemas, evidence rules
 * and model fallbacks as a scan in the browser. Its AI requests go through the included AI's own checks
 * (forwardAiRequest), in-process, as the scan's owner: the switch, allowed models, the daily and
 * spending limits and the usage records all apply as they would to the browser's requests. It saves the
 * finished guide to the owner's history, as the browser would, and records how long the scan took.
 *
 * Cancelling (scans.ts) changes the record; the worker watches it and stops the request in flight.
 */

export type WorkerDeps = Omit<ProxyDeps, "verify">;

/** The worker gives up after this, comfortably before its function's 9-minute limit. */
export const WORKER_DEADLINE_MS = 8 * 60_000;

const DAY_MS = 86_400_000;

class Cancelled extends Error {
  constructor() {
    super("Cancelled");
    this.name = "Cancelled";
  }
}

class TooSlow extends Error {
  constructor() {
    super("This scan took too long. Try again.");
    this.name = "TooSlow";
  }
}

/** What the person is told when a scan fails; never anything that could name a key or a provider account. */
function failureMessage(e: unknown, proxyMessage: string | null): string {
  if (e instanceof TooSlow) return e.message;
  if (proxyMessage) return proxyMessage;
  if (e instanceof ProviderError || e instanceof NotFoundError) return e.message;
  return "Something went wrong. Please try again.";
}

/**
 * A fetch for the provider code that hands each request to forwardAiRequest, as `who`. It is the base
 * fetch of a managed client (web/src/lib/managed.ts), which sends `/<provider>/<path>`.
 */
function inProcessFetch(who: AiCaller, deps: WorkerDeps & { apiKey: string }): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const target = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://in-process");
    const r = route(target.pathname);
    if (!r) throw new Error("Unexpected request from the scan pipeline.");
    const text = typeof init?.body === "string" ? init.body : init?.body ? await new Response(init.body).text() : "";
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k.toLowerCase()] = v));
    let body: Json;
    try {
      body = JSON.parse(text) as Json;
    } catch {
      throw new Error("The scan pipeline sent a request that wasn't JSON.");
    }
    const res = await forwardAiRequest(
      who,
      { route: r, query: target.search.replace(/^\?/, ""), body, rawBytes: Buffer.byteLength(text), headers, signal: init?.signal ?? undefined },
      deps,
    );
    return new Response(res.body, { status: res.status, headers: res.headers });
  }) as typeof fetch;
}

export async function runScan(id: string, deps: WorkerDeps): Promise<void> {
  const { store, config } = deps;
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});
  const iso = () => now().toISOString();

  // Claim it: only a queued scan that isn't stale, so a repeated trigger or a cancelled scan does nothing.
  const job = await store.updateScan(id, (j) =>
    j.status === "queued" && current(j, now()).status === "queued" ? { status: firstStep(j.level), startedAt: iso(), updatedAt: iso() } : null,
  );
  if (!job) return;

  /** Moves the scan on, unless it was cancelled meanwhile; false if it was. */
  const advance = async (status: ScanStatus) =>
    !!(await store.updateScan(id, (j) => (j.status === "cancelled" ? null : { status, updatedAt: iso() })));

  const fail = async (message: string) => {
    const at = iso();
    const failed = await store.updateScan(id, (j) =>
      j.status === "cancelled"
        ? null
        : { status: "failed", error: message, input: retryInput(j.input), finishedAt: at, updatedAt: at, expiresAt: new Date(now().getTime() + SCAN_FAILED_RETENTION_DAYS * DAY_MS).toISOString() },
    );
    if (failed) await recordTiming(store, failed, "error", now());
  };

  const settings = await store.getSettings(defaultSettings(config));
  const isAdmin = config.adminEmails.has(job.email);
  const member = isAdmin ? null : await store.getMember(job.email);
  if (!deps.apiKey) return fail("The included AI isn't set up yet. Use your own API key for now.");
  if (!settings.includedAiEnabled) return fail("An admin has switched the included AI off for now. Use your own API key in AI settings.");
  if (!isAdmin && !member?.allowed) return fail("Your account doesn't have access to the included AI. Ask an admin for access, or use your own API key.");

  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(new TooSlow()), WORKER_DEADLINE_MS);
  const stopWatching = store.watchScan(id, (j) => {
    if (!j || j.status === "cancelled") controller.abort(new Cancelled());
  });

  const client = createManagedClient(config.provider, async () => "background-scan", inProcessFetch({ email: job.email, isAdmin, member }, { ...deps, apiKey: deps.apiKey }), "");
  const ai: AiSettings = {
    provider: config.provider,
    routing: settings.routing,
    apiKey: MANAGED_KEY_PLACEHOLDER,
    fetch: client.fetch,
    tagRequests: true,
    canFallBack: () => client.canFallBack(),
  };

  try {
    const input = job.input ?? {};
    const { signal } = controller;
    let produced;
    if (job.level >= 3) {
      if (!input.identification) throw new Error("A full guide needs the confirmed title.");
      const onStep = async (step: GuideStep) => {
        if (step === "write" && !(await advance("writing"))) controller.abort(new Cancelled());
      };
      const level = job.level as 3 | 4;
      produced = await analyzeMedia(ai, `full${level}.review`, input.identification, input.catalog ?? [], input.reviewPrompt ?? "", signal, onStep);
    } else {
      const quick = input.identification ? { identification: input.identification } : { typedQuery: input.typedQuery };
      produced = await quickCheck(ai, job.level as 1 | 2, quick, signal);
    }
    if (signal.aborted) throw signal.reason;
    if (!(await advance("saving"))) return;

    const guide = newSavedGuide({ report: produced.value, model: produced.model, generatedAt: iso(), level: job.level }, job.owner, now());
    if (typeof guide === "string") throw new Error(guide);
    await store.saveGuide(guide);
    const at = iso();
    const { media } = produced.value;
    const done = await store.updateScan(id, () => ({
      status: "done",
      guideId: guide.id,
      title: media.title.trim(),
      creator: media.creator,
      mediaType: media.mediaType,
      year: media.year,
      input: null,
      error: null,
      finishedAt: at,
      updatedAt: at,
      // Until it's opened, or the guide expires.
      expiresAt: guide.expiresAt,
    }));
    if (done) await recordTiming(store, done, "ok", now());
  } catch (e) {
    const reason = controller.signal.aborted ? controller.signal.reason : e;
    // Cancelled: scans.ts has recorded it already.
    if (reason instanceof Cancelled) return;
    log("background scan failed", { id, level: job.level, error: String(reason).slice(0, 300) });
    await fail(failureMessage(reason, reason instanceof TooSlow ? null : client.lastError()));
  } finally {
    clearTimeout(deadline);
    stopWatching();
  }
}
