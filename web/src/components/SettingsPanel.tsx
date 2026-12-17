import { useEffect, useId, useState } from "react";
import { managedAi, type AccountState } from "../lib/account";
import { PROVIDERS, type ProviderId } from "../lib/providers";
import { SignInButton } from "./AccountMenu";
import { EyeIcon, EyeOffIcon, KeyIcon, ShieldIcon, SettingsIcon, SparkIcon } from "./Icons";
import { forgetAllKeys, initialKey, rememberKey, savePrefs, type Prefs } from "../lib/settings";

interface Props {
  /** The panel's id, so the page can move focus to it when it opens. */
  id?: string;
  prefs: Prefs;
  apiKey: string;
  account: AccountState;
  onPrefsChange: (p: Prefs) => void;
  onApiKeyChange: (k: string) => void;
  onDone: () => void;
}

export function SettingsPanel({ id: panelId, prefs, apiKey, account, onPrefsChange, onApiKeyChange, onDone }: Props) {
  const [showKey, setShowKey] = useState(false);
  const [liveModels, setLiveModels] = useState<{ provider: ProviderId; models: string[] } | null>(null);
  const id = useId();
  const provider = PROVIDERS[prefs.provider];
  const managed = managedAi(account);
  const usingIncluded = !!managed && prefs.useIncluded;

  // Fill the model autocomplete with what this key can actually use (Gemini), once the key looks complete.
  useEffect(() => {
    const list = provider.listModels;
    if (!list || apiKey.length < 20) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      list({ apiKey, model: "", signal: controller.signal })
        .then((models) => setLiveModels({ provider: provider.id, models }))
        .catch(() => {}); // the suggested list is a fine fallback
    }, 400);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [provider, apiKey]);

  const modelOptions = [
    ...new Set([...provider.suggestedModels, ...(liveModels?.provider === provider.id ? liveModels.models : [])]),
  ];

  function update(next: Prefs, key = apiKey) {
    savePrefs(next);
    onPrefsChange(next);
    if (next.rememberKey) rememberKey(next.provider, key);
  }

  function changeProvider(p: ProviderId) {
    const key = initialKey(prefs, p);
    onApiKeyChange(key);
    update({ ...prefs, provider: p }, key);
  }

  function changeKey(k: string) {
    onApiKeyChange(k);
    if (prefs.rememberKey) rememberKey(prefs.provider, k);
  }

  function toggleRemember(checked: boolean) {
    if (!checked) forgetAllKeys();
    update({ ...prefs, rememberKey: checked });
  }

  return (
    <section className="card settings" id={panelId} tabIndex={-1} aria-labelledby={`${id}-h`}>
      <div className="card-head">
        <span className="card-icon">
          <SettingsIcon />
        </span>
        <h2 id={`${id}-h`}>Your AI provider</h2>
      </div>
      <AccessNote account={account} />

      {managed && (
        <div className="mode-picker" role="radiogroup" aria-label="How to run the AI">
          <label className={`mode-option${usingIncluded ? " selected" : ""}`}>
            <input type="radio" name={`${id}-mode`} checked={usingIncluded} onChange={() => update({ ...prefs, useIncluded: true })} />
            <SparkIcon size={18} />
            <span>
              <strong>Included AI</strong>
              <span className="mode-sub">
                Ready to use—no API key needed. Powered by {brandName(managed.provider)}
                {managed.dailyRequestLimit > 0 && <>, up to about {Math.max(1, Math.floor(managed.dailyRequestLimit / 3))} guides a day</>}.
              </span>
            </span>
          </label>
          <label className={`mode-option${!usingIncluded ? " selected" : ""}`}>
            <input type="radio" name={`${id}-mode`} checked={!usingIncluded} onChange={() => update({ ...prefs, useIncluded: false })} />
            <KeyIcon size={18} />
            <span>
              <strong>My own API key</strong>
              <span className="mode-sub">Choose your own provider and model, and pay them directly.</span>
            </span>
          </label>
        </div>
      )}

      {usingIncluded ? (
        <p className="lock-note">
          <ShieldIcon size={18} />
          <span>
            Photos and titles are sent to {companyName(managed.provider)} through this site, but photos aren't saved. The
            site counts how much AI you use to manage site costs.
          </span>
        </p>
      ) : (
      <>
      <p className="lock-note">
        <ShieldIcon size={18} />
        <span>
          Your key goes straight from this browser to {companyName(prefs.provider)}—it's never sent to or saved on our
          servers.
        </span>
      </p>

      <label htmlFor={`${id}-provider`}>Provider</label>
      <select
        id={`${id}-provider`}
        value={prefs.provider}
        onChange={(e) => changeProvider(e.target.value as ProviderId)}
      >
        {Object.values(PROVIDERS).map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
      </select>

      <label htmlFor={`${id}-model`}>Model for identifying covers</label>
      <input
        id={`${id}-model`}
        list={`${id}-models`}
        value={prefs.models[prefs.provider] ?? ""}
        placeholder={provider.defaultModel}
        spellCheck={false}
        autoCapitalize="off"
        onChange={(e) => update({ ...prefs, models: { ...prefs.models, [prefs.provider]: e.target.value } })}
      />
      <datalist id={`${id}-models`}>
        {modelOptions.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      <p className="hint">Reads uploaded cover photos. Needs image input—a fast, low-cost model works well.</p>

      <label htmlFor={`${id}-review-model`}>Model for writing guides</label>
      <input
        id={`${id}-review-model`}
        list={`${id}-models`}
        value={prefs.reviewModels[prefs.provider] ?? ""}
        placeholder={provider.defaultReviewModel}
        spellCheck={false}
        autoCapitalize="off"
        onChange={(e) => update({ ...prefs, reviewModels: { ...prefs.reviewModels, [prefs.provider]: e.target.value } })}
      />
      <p className="hint">Researches titles online and evaluates content. Needs web search—a stronger model catches more nuance.</p>
      <div className="hint level-models" data-testid="level-models">
        <p>How the slider uses these models:</p>
        <ul>
          <li>
            <strong>Quickest:</strong>{" "}
            {provider.decisionModel ? (
              <>
                Identify model reads the cover; <code>{provider.decisionModel}</code> answers quick checks (falls back to
                your guide model if unavailable).
              </>
            ) : (
              "Identify model reads the cover and answers quick checks in one step, so it needs web search too."
            )}
          </li>
          <li>
            <strong>Quick + Web:</strong> Guide model runs a brief web check.
          </li>
          <li>
            <strong>Standard Guide:</strong> Identify model writes the full guide.
          </li>
          <li>
            <strong>Deep Guide:</strong> Guide model writes the full guide.
          </li>
        </ul>
      </div>

      <label htmlFor={`${id}-key`}>API key</label>
      <div className="key-field">
        <input
          id={`${id}-key`}
          type={showKey ? "text" : "password"}
          value={apiKey}
          placeholder={provider.keyPlaceholder}
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="off"
          onChange={(e) => changeKey(e.target.value.trim())}
        />
        <button
          type="button"
          className="key-toggle"
          onClick={() => setShowKey((v) => !v)}
          aria-label={showKey ? "Hide API key" : "Show API key"}
          aria-pressed={showKey}
          aria-controls={`${id}-key`}
          title={showKey ? "Hide API key" : "Show API key"}
        >
          {showKey ? <EyeOffIcon size={18} /> : <EyeIcon size={18} />}
        </button>
      </div>
      <p className="hint">
        <a href={provider.keyUrl} target="_blank" rel="noopener noreferrer">
          Get {/^[AEIOU]/.test(companyName(prefs.provider)) ? "an" : "a"} {companyName(prefs.provider)} API key
        </a>
        . Tip: set a low monthly spending limit in your provider's dashboard.
      </p>

      <label className="checkbox">
        <input type="checkbox" checked={prefs.rememberKey} onChange={(e) => toggleRemember(e.target.checked)} />
        Save my key on this device
      </label>
      <p className="hint">
        {prefs.rememberKey
          ? "Stored only in this browser. Skip this on shared computers."
          : "Kept only in memory, and forgotten when you close this tab."}
      </p>

      </>
      )}

      <div className="actions">
        <button type="button" onClick={onDone} disabled={!usingIncluded && !apiKey}>
          Done
        </button>
        {!usingIncluded && prefs.rememberKey && (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              forgetAllKeys();
              onApiKeyChange("");
              update({ ...prefs, rememberKey: false });
            }}
          >
            Forget saved keys
          </button>
        )}
      </div>
    </section>
  );
}

/** "Google" for "Google (Gemini)". */
const companyName = (p: ProviderId) => PROVIDERS[p].label.split(" ")[0] ?? PROVIDERS[p].label;
/** "Google Gemini" for "Google (Gemini)". */
const brandName = (p: ProviderId) => PROVIDERS[p].label.replace(/\s*\((.+)\)$/, " $1");

/** Explains the included AI: how to get it, or why this person can't use it yet. */
function AccessNote({ account }: { account: AccountState }) {
  if (account.status === "loading") return null;
  if (account.status === "signedOut") {
    return (
      <div className="access-note">
        <p>
          <strong>Have access to the included AI?</strong> Sign in to use it without a key of your own.
        </p>
        <SignInButton />
        {account.error && <p className="field-error">{account.error}</p>}
      </div>
    );
  }
  if (account.error) return <p className="access-note field-error">{account.error}</p>;
  const session = account.session;
  if (!session) return null;
  if (!session.allowed) {
    return (
      <p className="access-note" data-testid="no-access">
        You're signed in as <strong>{session.email}</strong>, but your account doesn't have access to the included AI yet.
        Talk to an admin to get access. Until then, you can use your own API key below.
      </p>
    );
  }
  if (!session.managed?.configured) {
    return <p className="access-note">The included AI isn't available right now. Use your own API key for now.</p>;
  }
  return null;
}
