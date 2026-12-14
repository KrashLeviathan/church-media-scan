import { useEffect, useRef, useState } from "react";
import { idToken, initAccount, managedAi, useAccount } from "./lib/account";
import { createManagedClient, MANAGED_KEY_PLACEHOLDER, type ManagedClient } from "./lib/managed";
import { ConfirmStep } from "./components/ConfirmStep";
import { Header } from "./components/Header";
import { alertId } from "./components/InlineAlert";
import { ArrowLeftIcon, ArrowRightIcon, CameraIcon, CheckIcon, InfoIcon, ShieldIcon } from "./components/Icons";
import { ReportView } from "./components/ReportView";
import { ScanStep, type ScanInput, type StepError } from "./components/ScanStep";
import { SettingsPanel } from "./components/SettingsPanel";
import { ShareBar } from "./components/ShareBar";
import { lookupCatalog, matchingRecords, type CatalogRecord } from "./lib/lookup";
import { PROVIDERS, ProviderError } from "./lib/providers";
import { saveGuide, type SaveState } from "./lib/saved";
import { analyzeMedia, identifyMedia, quickCheck, type AiSettings } from "./lib/scan";
import { isQuick, type AnyReport, type Identification, type QuickReport } from "./lib/schema";
import { initialKey, loadPrefs, loadReviewPrompt, modelFor, reviewModelFor, savePrefs, type Prefs } from "./lib/settings";

type Step =
  | { name: "scan" }
  | { name: "identifying" }
  | { name: "confirm"; identification: Identification; catalog: CatalogRecord[] | null }
  | { name: "analyzing"; identification: Identification }
  /** Fast mode: identifying and answering in one step. */
  | { name: "checking" }
  | { name: "report"; report: AnyReport; model: string; generatedAt: string; save: SaveState };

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
  // null until decided: opened automatically when there's no way to run the AI yet, then the person's choice.
  // "/?settings" (the AI settings link on other pages) opens them.
  const [settingsChoice, setSettingsChoice] = useState<boolean | null>(() => (new URLSearchParams(window.location.search).has("settings") ? true : null));
  const accountSettled = account.status === "signedOut" || (account.status === "signedIn" && (!!account.session || !!account.error));
  const settingsOpen = settingsChoice ?? false;
  const [noticeDismissed, setNoticeDismissed] = useState(false);
  const [step, setStep] = useState<Step>({ name: "scan" });
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  // Shown below the button that led to it (ScanStep, ConfirmStep); `id` tells a repeat of the same message apart.
  const [error, setErrorState] = useState<StepError | null>(null);
  const setError = (message: string | null) => setErrorState(message === null ? null : { message, id: alertId() });
  const abortRef = useRef<AbortController | null>(null);
  const managedRef = useRef<ManagedClient | null>(null);

  useEffect(initAccount, []);

  useEffect(() => {
    if (window.location.search) window.history.replaceState(null, "", "/");
  }, []);

  // Once we know whether the included AI is available, open settings if there's no way to run the AI yet.
  useEffect(() => {
    if (accountSettled) setSettingsChoice((choice) => choice ?? (!usingIncluded && !apiKey));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- decide once, when the account settles
  }, [accountSettled]);

  /** The AI settings for one scan; in included-AI mode, a fresh proxy client so errors are its own. */
  function aiSettings(): AiSettings {
    if (usingIncluded) {
      managedRef.current = createManagedClient(managed.provider, idToken);
      return {
        provider: managed.provider,
        model: managed.model,
        reviewModel: managed.reviewModel,
        decisionModel: managed.decisionModel ?? undefined,
        apiKey: MANAGED_KEY_PLACEHOLDER,
        fetch: managedRef.current.fetch,
      };
    }
    managedRef.current = null;
    return {
      provider: prefs.provider,
      model: modelFor(prefs, prefs.provider),
      reviewModel: reviewModelFor(prefs, prefs.provider),
      decisionModel: PROVIDERS[prefs.provider].decisionModel,
      apiKey,
    };
  }

  /** The included AI's own explanation (no access, daily limit, ...) beats the provider code's generic one. */
  function scanError(e: unknown): string {
    return managedRef.current?.lastError() ?? friendlyError(e);
  }

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => () => void (previewUrl && URL.revokeObjectURL(previewUrl)), [previewUrl]);

  function newController(): AbortController {
    abortRef.current?.abort();
    abortRef.current = new AbortController();
    return abortRef.current;
  }

  function requireKey(): boolean {
    if (usingIncluded || apiKey.trim()) return true;
    setSettingsChoice(true);
    setError("Add your AI provider and API key first. AI settings are open at the top of the page.");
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

  function setFastMode(fastMode: boolean) {
    const next = { ...prefs, fastMode };
    savePrefs(next);
    setPrefs(next);
  }

  /** Shows a finished guide or quick check, then saves it for 30 days (the short share link and the history). */
  function showReport(payload: { report: AnyReport; model: string; generatedAt: string }) {
    const { report } = payload;
    setStep({ name: "report", ...payload, save: { status: "saving" } });
    window.scrollTo({ top: 0, behavior: "smooth" });
    const settle = (save: SaveState) => setStep((s) => (s.name === "report" && s.report === report ? { ...s, save } : s));
    saveGuide(payload, account.status === "signedIn").then(
      (ref) => settle({ status: "saved", ref }),
      (e: unknown) => settle({ status: "failed", message: e instanceof Error ? e.message : "Couldn't save this guide." }),
    );
  }

  async function handleScan(input: ScanInput) {
    if (!requireKey()) return;
    setError(null);
    setPreviewUrl(input.previewUrl ?? null);
    if (prefs.fastMode) return handleQuick(input);
    const { signal } = newController();
    setStep({ name: "identifying" });
    const settings = aiSettings();
    try {
      const identification = await identifyMedia(
        settings,
        { image: input.image, typedQuery: input.typedQuery },
        signal,
      );
      if (signal.aborted) return;
      setStep({ name: "confirm", identification, catalog: null });
      const catalog = await findCatalog(identification, signal);
      if (!signal.aborted) {
        setStep((s) => (s.name === "confirm" && s.identification === identification ? { ...s, catalog } : s));
      }
    } catch (e) {
      if (signal.aborted) return;
      setError(scanError(e));
      setStep({ name: "scan" });
    }
  }

  /** Fast mode: one call reads the cover and answers the quick questions; no confirm step. */
  async function handleQuick(input: ScanInput) {
    const { signal } = newController();
    setStep({ name: "checking" });
    const settings = aiSettings();
    try {
      const report = await quickCheck(settings, { image: input.image, typedQuery: input.typedQuery }, signal);
      if (signal.aborted) return;
      const model = report.method === "decisions" ? settings.decisionModel! : settings.model;
      showReport({ report, model, generatedAt: new Date().toISOString() });
    } catch (e) {
      if (signal.aborted) return;
      setError(scanError(e));
      setStep({ name: "scan" });
    }
  }

  /** From a quick check to the full guide: the usual confirm step, filled in with what fast mode found. */
  async function handleFullGuide(report: QuickReport) {
    setError(null);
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
      notes: "Fast mode found this title.",
    };
    setStep({ name: "confirm", identification, catalog: null });
    window.scrollTo({ top: 0, behavior: "smooth" });
    try {
      const catalog = await findCatalog(identification, signal);
      if (!signal.aborted) setStep((s) => (s.name === "confirm" && s.identification === identification ? { ...s, catalog } : s));
    } catch {
      if (!signal.aborted) setStep((s) => (s.name === "confirm" && s.identification === identification ? { ...s, catalog: [] } : s));
    }
  }

  async function handleAnalyze(identification: Identification, found: CatalogRecord[]) {
    if (!requireKey()) return;
    setError(null);
    const { signal } = newController();
    setStep({ name: "analyzing", identification });
    let catalog = matchingRecords(found, identification.title);
    const settings = aiSettings();
    try {
      // Nothing matches this title (e.g. it was corrected on the Confirm step): look it up again.
      if (catalog.length === 0) {
        catalog = await findCatalog(identification, signal);
        if (signal.aborted) return;
      }
      const report = await analyzeMedia(settings, identification, catalog, loadReviewPrompt(), signal);
      if (signal.aborted) return;
      showReport({ report, model: settings.reviewModel ?? settings.model, generatedAt: new Date().toISOString() });
    } catch (e) {
      if (signal.aborted) return;
      setError(scanError(e));
      setStep({ name: "confirm", identification, catalog });
    }
  }

  // Fast mode's steps: scan, then the answers. Switching modes on the scan page switches the list.
  const quickFlow = step.name === "checking" || (step.name === "report" ? isQuick(step.report) : step.name === "scan" && prefs.fastMode);

  function startOver() {
    abortRef.current?.abort();
    setError(null);
    setPreviewUrl(null);
    setStep({ name: "scan" });
  }

  return (
    <div className="app">
      <Header onSettings={() => setSettingsChoice(!settingsOpen)} settingsOpen={settingsOpen} account={account} />
      <main id="main" tabIndex={-1}>
        {settingsOpen && (
          <SettingsPanel
            prefs={prefs}
            apiKey={apiKey}
            account={account}
            onPrefsChange={setPrefs}
            onApiKeyChange={setApiKey}
            onDone={() => setSettingsChoice(false)}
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

        {step.name === "scan" && (
          <ScanStep onSubmit={handleScan} fast={prefs.fastMode} onFastChange={setFastMode} error={error} />
        )}

        {step.name === "checking" && (
          <Busy
            label="Quick check"
            sub="Reading the cover, then quick answers to the big questions. Fast mode is quicker than a full guide, but less thorough."
            previewUrl={previewUrl}
            onCancel={startOver}
          />
        )}

        {step.name === "identifying" && (
          <Busy
            label="Identifying"
            sub="Reading the cover and matching it to a title"
            previewUrl={previewUrl}
            onCancel={startOver}
          />
        )}

        {step.name === "confirm" && (
          <ConfirmStep
            identification={step.identification}
            catalog={step.catalog}
            previewUrl={previewUrl}
            onAnalyze={handleAnalyze}
            onStartOver={startOver}
            error={error}
          />
        )}

        {step.name === "analyzing" && (
          <Busy
            label={`Reviewing “${step.identification.title}”`}
            sub="Searching reviews, then weighing content, themes and worldview. This can take a minute or two."
            previewUrl={previewUrl}
            onCancel={startOver}
          />
        )}

        {step.name === "report" && (
          <>
            <ReportView report={step.report} generatedAt={step.generatedAt} model={step.model} />
            {isQuick(step.report) && (
              <FullGuideOffer report={step.report} onFullGuide={handleFullGuide} />
            )}
            <ShareBar payload={{ report: step.report, model: step.model, generatedAt: step.generatedAt }} save={step.save} />
            <div className="actions center">
              <button type="button" className="secondary" onClick={startOver}>
                <CameraIcon size={18} />
                Scan something else
              </button>
            </div>
          </>
        )}
      </main>
      <footer className="footer">
        <ShieldIcon size={16} />
        <p>
          {usingIncluded
            ? "Photos pass through this site to the AI provider and are never kept. Finished guides are saved for 30 days so you can find and share them, then deleted."
            : "Photos go straight from your device to the AI provider you choose, using your own key, and are never kept. Finished guides are saved for 30 days so you can find and share them, then deleted."}
        </p>
      </footer>
    </div>
  );
}

const STEPS = ["Scan", "Confirm", "Guide"];
const QUICK_STEPS = ["Scan", "Quick check"];

function stepIndex(name: Step["name"]): number {
  if (name === "scan" || name === "identifying" || name === "checking") return 0;
  if (name === "confirm" || name === "analyzing") return 1;
  // The last step: the guide, or the quick check (StepProgress caps it at fast mode's two steps).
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
