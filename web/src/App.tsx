import { useEffect, useRef, useState } from "react";
import { idToken, initAccount, managedAi, useAccount } from "./lib/account";
import { createManagedClient, MANAGED_KEY_PLACEHOLDER, type ManagedClient } from "./lib/managed";
import { ConfirmStep } from "./components/ConfirmStep";
import { Header } from "./components/Header";
import { AlertIcon, ArrowLeftIcon, CameraIcon, CheckIcon, InfoIcon, ShieldIcon } from "./components/Icons";
import { ReportView } from "./components/ReportView";
import { ScanStep, type ScanInput } from "./components/ScanStep";
import { SettingsPanel } from "./components/SettingsPanel";
import { ShareBar } from "./components/ShareBar";
import { lookupCatalog, matchingRecords, type CatalogRecord } from "./lib/lookup";
import { ProviderError } from "./lib/providers";
import { saveGuide, type SaveState } from "./lib/saved";
import { analyzeMedia, identifyMedia, type AiSettings } from "./lib/scan";
import type { Identification, Report } from "./lib/schema";
import { initialKey, loadPrefs, loadReviewPrompt, modelFor, reviewModelFor, type Prefs } from "./lib/settings";

type Step =
  | { name: "scan" }
  | { name: "identifying" }
  | { name: "confirm"; identification: Identification; catalog: CatalogRecord[] | null }
  | { name: "analyzing"; identification: Identification }
  | { name: "report"; report: Report; model: string; generatedAt: string; save: SaveState };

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
  const [error, setError] = useState<string | null>(null);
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
      return { provider: managed.provider, model: managed.model, reviewModel: managed.reviewModel, apiKey: MANAGED_KEY_PLACEHOLDER, fetch: managedRef.current.fetch };
    }
    managedRef.current = null;
    return { provider: prefs.provider, model: modelFor(prefs, prefs.provider), reviewModel: reviewModelFor(prefs, prefs.provider), apiKey };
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
    setError("Add your AI provider and API key first.");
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

  async function handleScan(input: ScanInput) {
    if (!requireKey()) return;
    setError(null);
    setPreviewUrl(input.previewUrl ?? null);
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
      const payload = { report, model: settings.reviewModel ?? settings.model, generatedAt: new Date().toISOString() };
      setStep({ name: "report", ...payload, save: { status: "saving" } });
      window.scrollTo({ top: 0, behavior: "smooth" });
      // Save it for 30 days: that makes the short share link and puts it in the person's history.
      const settle = (save: SaveState) => setStep((s) => (s.name === "report" && s.report === report ? { ...s, save } : s));
      saveGuide(payload, account.status === "signedIn").then(
        (ref) => settle({ status: "saved", ref }),
        (e: unknown) => settle({ status: "failed", message: e instanceof Error ? e.message : "Couldn't save this guide." }),
      );
    } catch (e) {
      if (signal.aborted) return;
      setError(scanError(e));
      setStep({ name: "confirm", identification, catalog });
    }
  }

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

        <StepProgress current={stepIndex(step.name)} />

        {error && (
          <div className="alert" role="alert">
            <AlertIcon size={18} />
            <span>{error}</span>
          </div>
        )}

        {step.name === "scan" && <ScanStep onSubmit={handleScan} />}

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

const STEPS = ["Scan", "Confirm", "Guide"] as const;

function stepIndex(name: Step["name"]): number {
  if (name === "scan" || name === "identifying") return 0;
  if (name === "confirm" || name === "analyzing") return 1;
  return 2;
}

function StepProgress({ current }: { current: number }) {
  return (
    <ol className="steps" aria-label="Progress">
      {STEPS.map((label, i) => (
        <li
          key={label}
          className={i < current ? "done" : i === current ? "current" : ""}
          aria-current={i === current ? "step" : undefined}
        >
          <span className="dot">{i < current ? <CheckIcon size={14} strokeWidth={2.6} /> : i + 1}</span>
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
