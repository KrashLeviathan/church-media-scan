import { useEffect, useId, useState } from "react";
import { PROVIDERS, type ProviderId } from "../lib/providers";
import { EyeIcon, EyeOffIcon, ShieldIcon, SettingsIcon } from "./Icons";
import { forgetAllKeys, initialKey, modelFor, rememberKey, reviewModelFor, savePrefs, type Prefs } from "../lib/settings";

interface Props {
  prefs: Prefs;
  apiKey: string;
  onPrefsChange: (p: Prefs) => void;
  onApiKeyChange: (k: string) => void;
  onDone: () => void;
}

export function SettingsPanel({ prefs, apiKey, onPrefsChange, onApiKeyChange, onDone }: Props) {
  const [showKey, setShowKey] = useState(false);
  const [liveModels, setLiveModels] = useState<{ provider: ProviderId; models: string[] } | null>(null);
  const id = useId();
  const provider = PROVIDERS[prefs.provider];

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
    <section className="card settings" aria-labelledby={`${id}-h`}>
      <div className="card-head">
        <span className="card-icon">
          <SettingsIcon />
        </span>
        <h2 id={`${id}-h`}>Your AI provider</h2>
      </div>
      <p className="lock-note">
        <ShieldIcon size={18} />
        <span>
          Bring your own API key. It's sent only to {provider.label.split(" ")[0]}, directly from this browser, and is
          never sent to or stored on our servers.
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
      <p className="hint">Using: {modelFor(prefs, prefs.provider)}. It must support image input; a cheap, fast model is fine.</p>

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
      <p className="hint">
        Using: {reviewModelFor(prefs, prefs.provider)}. It researches the title on the web and judges the content, so a
        stronger model catches more. It must support web search.
      </p>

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
          Get a {provider.label.split(" ")[0]} API key
        </a>
        . Tip: set a low monthly spending limit on the key.
      </p>

      <label className="checkbox">
        <input type="checkbox" checked={prefs.rememberKey} onChange={(e) => toggleRemember(e.target.checked)} />
        Remember my key on this device
      </label>
      <p className="hint">
        {prefs.rememberKey
          ? "Your key is saved in this browser's local storage. Don't use this on a shared computer."
          : "Your key is kept only in memory and is forgotten when you close this tab."}
      </p>

      <div className="actions">
        <button type="button" onClick={onDone} disabled={!apiKey}>
          Done
        </button>
        {prefs.rememberKey && (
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
