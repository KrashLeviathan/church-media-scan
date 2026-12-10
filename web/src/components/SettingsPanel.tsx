import { useId } from "react";
import { PROVIDERS, type ProviderId } from "../lib/providers";
import { forgetAllKeys, loadRememberedKey, modelFor, rememberKey, savePrefs, type Prefs } from "../lib/settings";

interface Props {
  prefs: Prefs;
  apiKey: string;
  onPrefsChange: (p: Prefs) => void;
  onApiKeyChange: (k: string) => void;
  onDone: () => void;
}

export function SettingsPanel({ prefs, apiKey, onPrefsChange, onApiKeyChange, onDone }: Props) {
  const id = useId();
  const provider = PROVIDERS[prefs.provider];

  function update(next: Prefs, key = apiKey) {
    savePrefs(next);
    onPrefsChange(next);
    if (next.rememberKey) rememberKey(next.provider, key);
  }

  function changeProvider(p: ProviderId) {
    const key = prefs.rememberKey ? loadRememberedKey(p) : "";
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
      <h2 id={`${id}-h`}>Your AI provider</h2>
      <p className="muted">
        Bring your own API key. It's sent only to {provider.label.split(" ")[0]}, directly from this browser, and is
        never sent to or stored on our servers.
      </p>

      <label htmlFor={`${id}-provider`}>Provider</label>
      <select id={`${id}-provider`} value={prefs.provider} onChange={(e) => changeProvider(e.target.value as ProviderId)}>
        {Object.values(PROVIDERS).map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
      </select>

      <label htmlFor={`${id}-model`}>Model</label>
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
        {provider.suggestedModels.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      <p className="hint">Using: {modelFor(prefs, prefs.provider)}. It must support image input.</p>

      <label htmlFor={`${id}-key`}>API key</label>
      <input
        id={`${id}-key`}
        type="password"
        value={apiKey}
        placeholder={provider.keyPlaceholder}
        autoComplete="off"
        spellCheck={false}
        autoCapitalize="off"
        onChange={(e) => changeKey(e.target.value.trim())}
      />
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
