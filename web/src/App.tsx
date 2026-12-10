import { useEffect, useRef, useState } from "react";
import { ConfirmStep } from "./components/ConfirmStep";
import { Header } from "./components/Header";
import { ReportView } from "./components/ReportView";
import { ScanStep, type ScanInput } from "./components/ScanStep";
import { SettingsPanel } from "./components/SettingsPanel";
import { ShareBar } from "./components/ShareBar";
import { lookupCatalog, type CatalogRecord } from "./lib/lookup";
import type { FamilyContext } from "./lib/prompts";
import { ProviderError } from "./lib/providers";
import { analyzeMedia, identifyMedia, type AiSettings } from "./lib/scan";
import type { Identification, Report } from "./lib/schema";
import { loadPrefs, loadRememberedKey, modelFor, type Prefs } from "./lib/settings";

type Step =
  | { name: "scan" }
  | { name: "identifying" }
  | { name: "confirm"; identification: Identification; catalog: CatalogRecord[] | null }
  | { name: "analyzing"; identification: Identification }
  | { name: "report"; report: Report; model: string; generatedAt: string };

function friendlyError(error: unknown): string {
  if (error instanceof ProviderError) return error.message;
  if (error instanceof Error && error.message && !/key|token/i.test(error.message)) return error.message;
  return "Something went wrong. Please try again.";
}

export function App() {
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [apiKey, setApiKey] = useState(() => (prefs.rememberKey ? loadRememberedKey(prefs.provider) : ""));
  const [settingsOpen, setSettingsOpen] = useState(() => !apiKey);
  const [family, setFamily] = useState<FamilyContext>({ childAge: null, tradition: "general" });
  const [step, setStep] = useState<Step>({ name: "scan" });
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const settings: AiSettings = { provider: prefs.provider, model: modelFor(prefs, prefs.provider), apiKey };

  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => () => void (previewUrl && URL.revokeObjectURL(previewUrl)), [previewUrl]);

  function newController(): AbortController {
    abortRef.current?.abort();
    abortRef.current = new AbortController();
    return abortRef.current;
  }

  function requireKey(): boolean {
    if (apiKey.trim()) return true;
    setSettingsOpen(true);
    setError("Add your AI provider and API key first.");
    return false;
  }

  async function handleScan(input: ScanInput) {
    if (!requireKey()) return;
    setError(null);
    setPreviewUrl(input.previewUrl ?? null);
    const { signal } = newController();
    setStep({ name: "identifying" });
    try {
      const identification = await identifyMedia(settings, { image: input.image, typedQuery: input.typedQuery }, signal);
      if (signal.aborted) return;
      setStep({ name: "confirm", identification, catalog: null });
      const catalog = await lookupCatalog(
        [identification.title, identification.creator].filter(Boolean).join(" "),
        identification.mediaType,
        identification.isbn || undefined,
        signal,
      );
      if (!signal.aborted) {
        setStep((s) => (s.name === "confirm" && s.identification === identification ? { ...s, catalog } : s));
      }
    } catch (e) {
      if (signal.aborted) return;
      setError(friendlyError(e));
      setStep({ name: "scan" });
    }
  }

  async function handleAnalyze(identification: Identification, catalog: CatalogRecord[]) {
    if (!requireKey()) return;
    setError(null);
    const { signal } = newController();
    setStep({ name: "analyzing", identification });
    try {
      const report = await analyzeMedia(settings, identification, catalog, family, signal);
      if (signal.aborted) return;
      setStep({ name: "report", report, model: settings.model, generatedAt: new Date().toISOString() });
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) {
      if (signal.aborted) return;
      setError(friendlyError(e));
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
      <Header onSettings={() => setSettingsOpen((o) => !o)} settingsOpen={settingsOpen} />
      <main>
        {settingsOpen && (
          <SettingsPanel
            prefs={prefs}
            apiKey={apiKey}
            onPrefsChange={setPrefs}
            onApiKeyChange={setApiKey}
            onDone={() => setSettingsOpen(false)}
          />
        )}

        {error && (
          <div className="alert" role="alert">
            {error}
          </div>
        )}

        {step.name === "scan" && <ScanStep family={family} onFamilyChange={setFamily} onSubmit={handleScan} />}

        {step.name === "identifying" && (
          <Busy label="Identifying…" previewUrl={previewUrl} onCancel={startOver} />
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
          <Busy label={`Reviewing “${step.identification.title}”…`} previewUrl={previewUrl} onCancel={startOver} />
        )}

        {step.name === "report" && (
          <>
            <ShareBar payload={{ report: step.report, model: step.model, generatedAt: step.generatedAt }} />
            <ReportView report={step.report} generatedAt={step.generatedAt} model={step.model} />
            <div className="actions">
              <button type="button" className="secondary" onClick={startOver}>
                Scan something else
              </button>
            </div>
          </>
        )}
      </main>
      <footer className="footer">
        <p>
          Nothing you scan is stored by this site. Photos go straight from your device to the AI provider you
          choose, using your own key.
        </p>
      </footer>
    </div>
  );
}

function Busy({ label, previewUrl, onCancel }: { label: string; previewUrl: string | null; onCancel: () => void }) {
  return (
    <section className="card busy" aria-live="polite">
      {previewUrl && <img className="preview" src={previewUrl} alt="Your photo" />}
      <div className="spinner" aria-hidden="true" />
      <p>{label}</p>
      <button type="button" className="link" onClick={onCancel}>
        Cancel
      </button>
    </section>
  );
}
