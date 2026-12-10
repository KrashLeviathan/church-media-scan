import { PROVIDERS, type ProviderId } from "./providers";

/**
 * Settings live only in this browser. The provider and model are remembered for
 * convenience. The API key is kept in memory unless the person explicitly opts in
 * to remembering it on this device (localStorage); it is never sent to our servers.
 */
const PREFS_KEY = "cms.prefs.v1";
const KEY_PREFIX = "cms.key.v1.";

export interface Prefs {
  provider: ProviderId;
  models: Partial<Record<ProviderId, string>>;
  rememberKey: boolean;
}

const DEFAULT_PREFS: Prefs = { provider: "anthropic", models: {}, rememberKey: false };

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null; // e.g. storage disabled
  }
}

export function loadPrefs(): Prefs {
  try {
    const raw = storage()?.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    const p = JSON.parse(raw) as Partial<Prefs>;
    const provider = p.provider && p.provider in PROVIDERS ? p.provider : DEFAULT_PREFS.provider;
    const models = typeof p.models === "object" && p.models ? p.models : {};
    return { provider, models, rememberKey: p.rememberKey === true };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePrefs(prefs: Prefs): void {
  storage()?.setItem(PREFS_KEY, JSON.stringify(prefs));
}

export function modelFor(prefs: Prefs, provider: ProviderId): string {
  return prefs.models[provider]?.trim() || PROVIDERS[provider].defaultModel;
}

export function loadRememberedKey(provider: ProviderId): string {
  return storage()?.getItem(KEY_PREFIX + provider) ?? "";
}

export function rememberKey(provider: ProviderId, key: string): void {
  if (key) storage()?.setItem(KEY_PREFIX + provider, key);
  else storage()?.removeItem(KEY_PREFIX + provider);
}

export function forgetAllKeys(): void {
  for (const id of Object.keys(PROVIDERS)) storage()?.removeItem(KEY_PREFIX + id);
}
