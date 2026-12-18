import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { initAccount, managedAi, saveAccountLevel, useAccount } from "./lib/account";
import { canRunAi, startAiRun } from "./lib/ai";
import { useFeatures } from "./lib/features";
import type { ManagedClient } from "./lib/managed";
import { ConfirmStep } from "./components/ConfirmStep";
import { Header } from "./components/Header";
import { alertId } from "./components/InlineAlert";
import { ArrowLeftIcon, ArrowRightIcon, CameraIcon, CheckIcon, InfoIcon, ShieldIcon } from "./components/Icons";
import { FeedbackCard } from "./components/FeedbackCard";
import { ReportView } from "./components/ReportView";
import { ScanStep, type ScanInput, type StepError } from "./components/ScanStep";
import { SettingsPanel } from "./components/SettingsPanel";
import { ShareBar } from "./components/ShareBar";
import { pageView, track } from "./lib/analytics";
import { lookupCatalog, matchingRecords, type CatalogRecord } from "./lib/lookup";
import { startTiming, type ScanPhase } from "./lib/metrics";
import { ProviderError } from "./lib/providers";
import { saveGuide, type SaveState } from "./lib/saved";
import { shareTitle } from "./lib/share";
import { usePageTitle } from "./lib/title";
import { entryAt, isBusy, navEntry, newEntryKey, pageFor, pagePath, readNavEntry, type GuideLevel, type Page, type Step } from "./lib/flow";
import { isQuickLevel, LEVELS, type Level } from "./lib/routing";
import { analyzeMedia, identifyMedia, quickCheck, type AiSettings } from "./lib/scan";
import { isQuick, type AnyReport, type Identification, type QuickReport } from "./lib/schema";
import { initialKey, loadPrefs, loadReviewPrompt, savePrefs, type Prefs } from "./lib/settings";

/** A finished guide or quick check, as it is shown, saved and shared. */
type ReportPayload = { report: AnyReport; model: string; generatedAt: string; level?: Level };

function friendlyError(error: unknown): string {
  if (error instanceof ProviderError) return error.message;
  if (error instanceof Error && error.message && !/key|token/i.test(error.message)) return error.message;
  return "Something went wrong. Please try again.";
}

export function App() {
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [apiKey, setApiKey] = useState(() => initialKey(prefs, prefs.provider));
  const account = useAccount();
  const managed = managedAi(account);
  const usingIncluded = !!managed && prefs.useIncluded;
  // Closed at first, so a first visit opens on the scan page itself; "/?settings" (the AI settings
  // link on other pages) opens them.
  const [settingsOpen, setSettingsOpen] = useState(() => new URLSearchParams(window.location.search).has("settings"));
  const accountSettled = account.status === "signedOut" || (account.status === "signedIn" && (!!account.session || !!account.error));
  // No way to run the AI yet: the scan page's buttons lead to AI settings instead.
  const needsSetup = accountSettled && !usingIncluded && !apiKey.trim();
  const [noticeDismissed, setNoticeDismissed] = useState(false);
  // The page this history entry holds (see lib/flow.ts): after a reload, or Back from another page of
  // the site, that's where the person was. Only at that page's own address, though: "/" is always a new
  // scan page. A photo's preview doesn't outlive the document that made it.
  const [initial] = useState(() => entryAt(window.history.state, currentPath(), new Map()));
  const [step, setStep] = useState<Step>(() => (initial ? pageFor(initial, new Map()) : { name: "scan" }));
  const [entryKey, setEntryKey] = useState(() => initial?.key ?? newEntryKey());
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  /** The previews made in this document, which are kept so Back and Forward can show them again. */
  const previews = useRef(new Set<string>());
  /** How each guide's save ended, by generatedAt, for a guide's page shown again after it was left. */
  const saves = useRef(new Map<string, SaveState>());
  /** The error to show on the page a failed run goes back to. */
  const pendingError = useRef<string | null>(null);
  // Shown below the button that led to it (ScanStep, ConfirmStep); `id` tells a repeat of the same message apart.
  const [error, setErrorState] = useState<StepError | null>(null);
  const setError = (message: string | null) => setErrorState(message === null ? null : { message, id: alertId() });
  const abortRef = useRef<AbortController | null>(null);
  const managedRef = useRef<ManagedClient | null>(null);
  /** Whether the slider was moved on this visit: then the account's saved stop no longer applies. */
  const levelTouchedRef = useRef(false);
  const levelSyncRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const signedIn = account.status === "signedIn";

  useEffect(initAccount, []);

  // Signed in, the slider starts where the person last left it on any device. An account that has
  // never saved one, or that signs in after the slider was moved here, takes this browser's.
  const accountLevel = account.status === "signedIn" && account.session ? (account.session.level ?? null) : undefined;
  useEffect(() => {
    if (accountLevel === undefined) return;
    if (!levelTouchedRef.current && accountLevel !== null && LEVELS.includes(accountLevel)) {
      setPrefs((p) => {
        if (p.level === accountLevel) return p;
        const next = { ...p, level: accountLevel };
        savePrefs(next);
        return next;
      });
    } else if (accountLevel !== prefs.level) {
      void saveAccountLevel(prefs.level).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per session load
  }, [accountLevel]);

  useEffect(() => () => void (levelSyncRef.current && clearTimeout(levelSyncRef.current)), []);

  useEffect(() => {
    if (window.location.search) window.history.replaceState(window.history.state, "", window.location.pathname);
  }, []);

  // Keeps this history entry up to date with its page (a run's entry keeps the page it started from),
  // and its address with that page's (see lib/flow.ts), so the address bar can be copied or reloaded.
  // A layout effect, so the entry changes in the same task as the page on screen: a passive one runs a
  // task later, and a Back in between (just as a guide's save finishes, say) would leave this entry
  // holding the page as it was before, which a new document then shows (e.g. "couldn't confirm" a save).
  useLayoutEffect(() => {
    // Not while the page unloads (a reload just as a save finishes): moving the address then loses the entry's state.
    if (!isBusy(step) && !unloading) window.history.replaceState(navEntry(entryKey, step, previewUrl), "", pagePath(step));
  }, [step, entryKey, previewUrl]);

  usePageTitle(stepTitle(step));

  // Analytics (when it's on): each page of the flow as a page view, by name only.
  const reportKind = step.name === "report" ? (isQuick(step.report) ? "quick" : "guide") : null;
  useEffect(() => {
    pageView(analyticsPage(step.name, reportKind));
  }, [step.name, reportKind]);

  // Back and Forward: cancel whatever is running and show that entry's page.
  useEffect(() => {
    function onPopState(e: PopStateEvent) {
      abortRef.current?.abort();
      const entry = readNavEntry(e.state);
      const page = entry ? pageFor(entry, saves.current) : ({ name: "scan" } as const);
      const message = pendingError.current;
      pendingError.current = null;
      // Rendered at once, so the browser can put the scroll position back.
      flushSync(() => {
        setErrorState(message === null ? null : { message, id: alertId() });
        setEntryKey(entry?.key ?? newEntryKey());
        setPreviewUrl(entry?.preview && previews.current.has(entry.preview) ? entry.preview : null);
        setStep(page);
      });
      if (page.name === "confirm" && page.catalog === null) void fillCatalog(page.identification, newController().signal);
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  });

  // A confirm page restored before its catalog lookup finished: look it up again.
  useEffect(() => {
    if (step.name === "confirm" && step.catalog === null) void fillCatalog(step.identification, newController().signal);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for the page this entry opened on
  }, []);

  /** Opens AI settings at the top of the page, with focus on them. */
  function openSettings() {
    flushSync(() => setSettingsOpen(true));
    document.getElementById(SETTINGS_ID)?.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  /** The AI settings for one scan; in included-AI mode, a fresh proxy client so errors are its own. */
  function aiSettings(): AiSettings {
    const run = startAiRun(usingIncluded ? managed : null, prefs, apiKey);
    managedRef.current = run.client;
    return run.settings;
  }

  // Follow-up questions under a guide or quick check: when an admin has turned them on for this
  // person, and there's an AI to answer with.
  const features = useFeatures(account);
  const followUps =
    features?.followUps && canRunAi(usingIncluded ? managed : null, apiKey)
      ? { config: features.followUps, start: () => startAiRun(usingIncluded ? managed : null, prefs, apiKey), signedIn }
      : undefined;

  /** Times one part of a scan, for the admin page's Performance tab (see lib/metrics.ts). */
  function timer(phase: ScanPhase, level: Level, settings: AiSettings) {
    return startTiming({ phase, level, via: usingIncluded ? "included" : "own", provider: settings.provider }, signedIn);
  }

  /** The included AI's own explanation (no access, daily limit, ...) beats the provider code's generic one. */
  function scanError(e: unknown): string {
    return managedRef.current?.lastError() ?? friendlyError(e);
  }

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    const made = previews.current;
    return () => made.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  function newController(): AbortController {
    abortRef.current?.abort();
    abortRef.current = new AbortController();
    return abortRef.current;
  }

  /**
   * Moves to `next` in a new history entry, so Back returns to the current page. A run in progress
   * records `from`, the page Back (or its Cancel) returns to, which is the current page unless given.
   */
  function go(next: Step, preview: string | null, from?: Page) {
    const key = newEntryKey();
    const busy = isBusy(next);
    const page = busy ? (from ?? (isBusy(step) ? { name: "scan" as const } : step)) : next;
    window.history.pushState(navEntry(key, page, preview, busy), "", pagePath(page));
    setEntryKey(key);
    setPreviewUrl(preview);
    setStep(next);
  }

  /** The scan page a run starts from, which Back returns to: with the title that was typed, if any. */
  function scanPage(input: ScanInput): Page {
    const page: Page = input.typedQuery ? { name: "scan", query: input.typedQuery } : { name: "scan" };
    window.history.replaceState(navEntry(entryKey, page, null), "", "/");
    return page;
  }

  /** A run failed: back to the page it started from, with the reason under its button. */
  function runFailed(message: string) {
    pendingError.current = message;
    window.history.back();
  }

  /** Fills in the catalog records of the confirm page for `identification`, if it's still showing. */
  async function fillCatalog(identification: Identification, signal: AbortSignal) {
    let catalog: CatalogRecord[];
    try {
      catalog = await findCatalog(identification, signal);
    } catch {
      catalog = [];
    }
    if (!signal.aborted) setStep((s) => (s.name === "confirm" && s.identification === identification ? { ...s, catalog } : s));
  }

  function requireKey(): boolean {
    if (usingIncluded || apiKey.trim()) return true;
    openSettings();
    setError("Sign in or add your own AI key first. AI settings are open at the top of the page.");
    return false;
  }

  /** Catalog records for this exact title; a wrong AI-supplied ISBN can't bring in another book. */
  async function findCatalog(id: Identification, signal: AbortSignal): Promise<CatalogRecord[]> {
    const records = await lookupCatalog(
      [id.title, id.creator].filter(Boolean).join(" "),
      id.mediaType,
      id.isbn || undefined,
      signal,
    );
    return matchingRecords(records, id.title);
  }

  function setLevel(level: Level) {
    levelTouchedRef.current = true;
    const next = { ...prefs, level };
    savePrefs(next);
    setPrefs(next);
    if (!signedIn) return;
    // Dragging the slider passes through stops: save where it comes to rest.
    if (levelSyncRef.current) clearTimeout(levelSyncRef.current);
    levelSyncRef.current = setTimeout(() => void saveAccountLevel(level).catch(() => {}), 600);
  }

  /**
   * Shows a finished guide or quick check, then saves it for 30 days (the short share link and the
   * history). The promise settles once the save has.
   */
  function showReport(payload: ReportPayload): Promise<void> {
    setStep({ name: "report", ...payload, save: { status: "saving" } });
    window.scrollTo({ top: 0, behavior: "smooth" });
    return saveReport(payload);
  }

  /** Saves the guide on the report page; a failed save can be tried again from the share card. */
  function saveReport(payload: ReportPayload): Promise<void> {
    const { generatedAt } = payload;
    const settle = (save: SaveState, remember = true) => {
      if (remember) saves.current.set(generatedAt, save);
      setStep((s) => (s.name === "report" && s.generatedAt === generatedAt ? { ...s, save } : s));
    };
    settle({ status: "saving" }, false);
    return saveGuide(payload, account.status === "signedIn").then(
      (ref) => settle({ status: "saved", ref }),
      (e: unknown) => settle({ status: "failed", message: e instanceof Error ? e.message : "Couldn't save this guide." }),
    );
  }

  async function handleScan(input: ScanInput) {
    if (!requireKey()) return;
    setError(null);
    const preview = input.previewUrl ?? null;
    if (preview) previews.current.add(preview);
    const level = prefs.level;
    if (isQuickLevel(level)) return handleQuick(input, preview, level as 1 | 2);
    const guideLevel = level as GuideLevel;
    const { signal } = newController();
    go({ name: "identifying", typed: !input.image }, preview, scanPage(input));
    const settings = aiSettings();
    track("scan_start", { level, via: usingIncluded ? "included" : "own", input: input.image ? "photo" : "typed" });
    const done = timer("identify", guideLevel, settings);
    try {
      const identification = await identifyMedia(
        settings,
        `full${guideLevel}.identify`,
        { image: input.image, typedQuery: input.typedQuery },
        signal,
      );
      if (signal.aborted) return done("cancelled");
      done("ok");
      setStep({ name: "confirm", identification, catalog: null, level: guideLevel });
      void fillCatalog(identification, signal);
    } catch (e) {
      done(signal.aborted ? "cancelled" : "error");
      if (!signal.aborted) runFailed(scanError(e));
    }
  }

  /** A quick check: reads the cover (or the typed title) and answers the quick questions; no confirm step. */
  async function handleQuick(input: ScanInput, preview: string | null, level: 1 | 2) {
    const { signal } = newController();
    go({ name: "checking", typed: !input.image }, preview, scanPage(input));
    const settings = aiSettings();
    track("scan_start", { level, via: usingIncluded ? "included" : "own", input: input.image ? "photo" : "typed" });
    const done = timer("quick", level, settings);
    try {
      const { value: report, model } = await quickCheck(settings, level, { image: input.image, typedQuery: input.typedQuery }, signal);
      if (signal.aborted) return done("cancelled");
      done("ok", showReport({ report, model, generatedAt: new Date().toISOString(), level }));
    } catch (e) {
      done(signal.aborted ? "cancelled" : "error");
      if (!signal.aborted) runFailed(scanError(e));
    }
  }

  /** From a quick check to the best full guide: the usual confirm step, filled in with what the check found. */
  async function handleFullGuide(report: QuickReport) {
    setError(null);
    track("full_guide_from_quick");
    const { signal } = newController();
    const { media } = report;
    const identification: Identification = {
      found: true,
      title: media.title,
      creator: media.creator,
      mediaType: media.mediaType,
      year: media.year,
      isbn: "",
      confidence: "medium",
      notes: "The quick check found this title.",
    };
    go({ name: "confirm", identification, catalog: null, level: 4 }, previewUrl);
    window.scrollTo({ top: 0, behavior: "smooth" });
    await fillCatalog(identification, signal);
  }

  async function handleAnalyze(identification: Identification, found: CatalogRecord[], level: GuideLevel) {
    if (!requireKey()) return;
    setError(null);
    const { signal } = newController();
    // Back from the guide (or a failed or cancelled review) shows the confirm page as it was sent, edits included.
    const confirmed: Page = { name: "confirm", identification, catalog: found, level };
    window.history.replaceState(navEntry(entryKey, confirmed, previewUrl), "", pagePath(confirmed));
    go({ name: "analyzing", identification }, previewUrl, confirmed);
    let catalog = matchingRecords(found, identification.title);
    const settings = aiSettings();
    const done = timer("guide", level, settings);
    try {
      // Nothing matches this title (e.g. it was corrected on the Confirm step): look it up again.
      if (catalog.length === 0) {
        catalog = await findCatalog(identification, signal);
        if (signal.aborted) return done("cancelled");
      }
      const { value: report, model } = await analyzeMedia(settings, `full${level}.review`, identification, catalog, loadReviewPrompt(), signal);
      if (signal.aborted) return done("cancelled");
      done("ok", showReport({ report, model, generatedAt: new Date().toISOString(), level }));
    } catch (e) {
      done(signal.aborted ? "cancelled" : "error");
      if (!signal.aborted) runFailed(scanError(e));
    }
  }

  // A quick check's steps: scan, then the answers. Moving the slider on the scan page switches the list.
  const quickFlow = step.name === "checking" || (step.name === "report" ? isQuick(step.report) : step.name === "scan" && isQuickLevel(prefs.level));

  /** "Start over", "Scan something else": a new scan page, so Back still returns to this one. */
  function startOver() {
    abortRef.current?.abort();
    setError(null);
    go({ name: "scan" }, null);
    window.scrollTo({ top: 0 });
  }

  /** A run's Cancel: back to the page it started from, as the browser's Back does. */
  function cancelRun() {
    abortRef.current?.abort();
    window.history.back();
  }

  return (
    <div className="app">
      <Header onSettings={() => setSettingsOpen(!settingsOpen)} settingsOpen={settingsOpen} account={account} path="/" />
      <main id="main" tabIndex={-1}>
        {settingsOpen && (
          <SettingsPanel
            id={SETTINGS_ID}
            prefs={prefs}
            apiKey={apiKey}
            account={account}
            onPrefsChange={setPrefs}
            onApiKeyChange={setApiKey}
            onDone={() => setSettingsOpen(false)}
          />
        )}

        {!settingsOpen && !noticeDismissed && account.status === "signedIn" && account.session && !account.session.allowed && (
          <div className="notice" role="status" data-testid="no-access">
            <InfoIcon size={18} />
            <span>
              You're signed in as <strong>{account.session.email}</strong>, but your account doesn't have access to the
              included AI yet. Talk to an admin to get access. Until then, you can use your own API key in AI settings.
            </span>
            <button type="button" className="link" onClick={() => setNoticeDismissed(true)}>
              Dismiss
            </button>
          </div>
        )}

        <StepProgress steps={quickFlow ? QUICK_STEPS : STEPS} current={stepIndex(step.name)} />

        {step.name === "scan" && <ScanStep key={entryKey} initialQuery={step.query} onSubmit={handleScan} level={prefs.level} onLevelChange={setLevel} error={error} onGetStarted={needsSetup ? openSettings : undefined} />}

        {step.name === "checking" && (
          <Busy
            label="Quick check"
            sub={
              step.typed
                ? "Finding the title, then quick answers to the big questions. Quicker than a full guide, but less thorough."
                : "Reading the cover, then quick answers to the big questions. Quicker than a full guide, but less thorough."
            }
            previewUrl={previewUrl}
            onCancel={cancelRun}
          />
        )}

        {step.name === "identifying" && (
          <Busy
            label={step.typed ? "Looking it up" : "Identifying"}
            sub={step.typed ? "Matching what you typed to a title" : "Reading the cover and matching it to a title"}
            previewUrl={previewUrl}
            onCancel={cancelRun}
          />
        )}

        {step.name === "confirm" && (
          <ConfirmStep
            key={entryKey}
            identification={step.identification}
            catalog={step.catalog}
            previewUrl={previewUrl}
            onAnalyze={(id, found) => handleAnalyze(id, found, step.level)}
            onStartOver={startOver}
            error={error}
          />
        )}

        {step.name === "analyzing" && (
          <Busy
            label={`Reviewing “${step.identification.title}”`}
            sub="Searching reviews, then weighing content, themes and worldview. This can take a minute or two."
            previewUrl={previewUrl}
            onCancel={cancelRun}
          />
        )}

        {step.name === "report" && (
          <Fragment key={entryKey}>
            <ReportView
              report={step.report}
              generatedAt={step.generatedAt}
              model={step.model}
              level={step.level}
              expiresAt={step.save.status === "saved" ? step.save.ref.expiresAt : undefined}
              followUps={followUps}
            />
            {isQuick(step.report) && (
              <FullGuideOffer report={step.report} onFullGuide={handleFullGuide} />
            )}
            <ShareBar
              payload={{ report: step.report, model: step.model, generatedAt: step.generatedAt, level: step.level }}
              save={step.save}
              onRetry={() => void saveReport({ report: step.report, model: step.model, generatedAt: step.generatedAt, level: step.level })}
            />
            {step.save.status === "saved" && <FeedbackCard guideId={step.save.ref.id} quick={isQuick(step.report)} signedIn={signedIn} />}
            <div className="actions center">
              <button type="button" className="secondary" onClick={startOver}>
                <CameraIcon size={18} />
                Scan something else
              </button>
            </div>
          </Fragment>
        )}
      </main>
      <footer className="footer">
        <ShieldIcon size={16} />
        <p>
          {/* The own-key wording only once there's a key; until then, the general one. */}
          {usingIncluded || !apiKey.trim()
            ? "Your photos aren't saved—we only send them to the AI provider to read the cover. Finished guides stay available for 30 days so you can share them, then they're deleted. Shareable links are public, so you can easily send a guide to family or friends."
            : "Your photos and key never touch our servers—they go straight from your browser to your AI provider. Finished guides stay available for 30 days so you can share them, then they're deleted. Shareable links are public, so you can easily send a guide to family or friends."}
        </p>
      </footer>
    </div>
  );
}

const SETTINGS_ID = "ai-settings";

/** Whether the page is unloading (see the history effect in App); false again if it comes back from the back-forward cache. */
let unloading = false;
window.addEventListener("beforeunload", () => (unloading = true));
window.addEventListener("pageshow", () => (unloading = false));

/** The address bar's path, as main.tsx reads it. */
const currentPath = () => window.location.pathname.replace(/\/+$/, "") || "/";

/** The browser tab's title for each step. */
function stepTitle(step: Step): string | null {
  switch (step.name) {
    case "scan":
      return null;
    case "identifying":
      return step.typed ? "Looking it up" : "Identifying";
    case "checking":
      return "Quick check";
    case "confirm":
      return "Confirm the title";
    case "analyzing":
      return `Reviewing ${step.identification.title}`;
    case "report":
      return shareTitle(step.report);
  }
}

/** A page of the flow, as analytics names it. */
function analyticsPage(name: Step["name"], report: "quick" | "guide" | null): string {
  if (name === "report") return report === "quick" ? "Quick check result" : "Guide";
  return { scan: "Scan", identifying: "Identifying", checking: "Quick check", confirm: "Confirm", analyzing: "Reviewing" }[name];
}

const STEPS = ["Scan", "Confirm", "Guide"];
const QUICK_STEPS = ["Scan", "Quick check"];

function stepIndex(name: Step["name"]): number {
  if (name === "scan" || name === "identifying" || name === "checking") return 0;
  if (name === "confirm" || name === "analyzing") return 1;
  // The last step: the guide, or the quick check (StepProgress caps it at a quick check's two steps).
  return 2;
}

function StepProgress({ steps, current }: { steps: string[]; current: number }) {
  const at = Math.min(current, steps.length - 1);
  return (
    <ol className="steps" aria-label="Progress">
      {steps.map((label, i) => (
        <li
          key={label}
          className={i < at ? "done" : i === at ? "current" : ""}
          aria-current={i === at ? "step" : undefined}
        >
          <span className="dot">{i < at ? <CheckIcon size={14} strokeWidth={2.6} /> : i + 1}</span>
          {label}
        </li>
      ))}
    </ol>
  );
}

function Busy({
  label,
  sub,
  previewUrl,
  onCancel,
}: {
  label: string;
  sub: string;
  previewUrl: string | null;
  onCancel: () => void;
}) {
  return (
    <section className="card busy" aria-live="polite">
      {previewUrl ? (
        <div className="scanner">
          <img className="preview" src={previewUrl} alt="Your photo" />
        </div>
      ) : (
        <div className="orb" aria-hidden="true" />
      )}
      <p className="busy-label">
        {label}
        <span className="dots" aria-hidden="true" />
      </p>
      <p className="busy-sub">{sub}</p>
      <button type="button" className="link" onClick={onCancel}>
        <ArrowLeftIcon size={16} />
        Cancel
      </button>
    </section>
  );
}

/** After a quick check: the way to a full guide, with the same title filled in. */
function FullGuideOffer({ report, onFullGuide }: { report: QuickReport; onFullGuide: (r: QuickReport) => void }) {
  return (
    <section className="card full-offer">
      <div>
        <h2>Want the whole picture?</h2>
        <p className="muted">
          A full guide searches more sources, rates every content area with its source, and adds worldview notes and
          questions to talk about. It takes a minute or two.
        </p>
      </div>
      <button type="button" onClick={() => onFullGuide(report)}>
        Get the full guide
        <ArrowRightIcon size={18} />
      </button>
    </section>
  );
}
