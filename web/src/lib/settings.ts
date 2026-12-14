import { DEFAULT_REVIEW_PROMPT } from "./prompts";
import { PROVIDERS, type ProviderId } from "./providers";
import { DEFAULT_LEVEL, LEVELS, type Level } from "./routing";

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
  reviewModels: Partial<Record<ProviderId, string>>;
  rememberKey: boolean;
  /** When signed in with access, use the included AI rather than this browser's own key. */
  useIncluded: boolean;
  /** The scan page's speed/quality slider: 1 and 2 are quick checks, 3 and 4 full guides (see routing.ts). */
  level: Level;
}

const DEFAULT_PREFS: Prefs = { provider: "gemini", models: {}, reviewModels: {}, rememberKey: false, useIncluded: true, level: DEFAULT_LEVEL };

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
    const p = JSON.parse(raw) as Partial<Prefs> & { fastMode?: boolean };
    const provider = p.provider && p.provider in PROVIDERS ? p.provider : DEFAULT_PREFS.provider;
    const models = typeof p.models === "object" && p.models ? p.models : {};
    const reviewModels = typeof p.reviewModels === "object" && p.reviewModels ? p.reviewModels : {};
    // Before the slider there was a fast-mode switch: on was the quickest check, off the best guide.
    const level = (LEVELS as readonly unknown[]).includes(p.level) ? (p.level as Level) : p.fastMode === true ? 1 : DEFAULT_LEVEL;
    return { provider, models, reviewModels, rememberKey: p.rememberKey === true, useIncluded: p.useIncluded !== false, level };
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

export function reviewModelFor(prefs: Prefs, provider: ProviderId): string {
  return prefs.reviewModels[provider]?.trim() || PROVIDERS[provider].defaultReviewModel;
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

/**
 * Local development only: a key from web/.env.development.local (VITE_GEMINI_API_KEY etc.).
 * `import.meta.env.DEV` is false in production builds, so this whole branch, and any key, is
 * dropped from the bundle; Vite also never loads .env.development.local for `vite build`.
 */
const DEV_KEYS: Partial<Record<ProviderId, string>> = import.meta.env.DEV
  ? {
      anthropic: import.meta.env.VITE_ANTHROPIC_API_KEY,
      openai: import.meta.env.VITE_OPENAI_API_KEY,
      gemini: import.meta.env.VITE_GEMINI_API_KEY,
    }
  : {};

export function devKey(provider: ProviderId): string {
  return DEV_KEYS[provider]?.trim() ?? "";
}

/** The key to start with: one remembered on this device, else (in local dev) one from .env. */
export function initialKey(prefs: Prefs, provider: ProviderId): string {
  return (prefs.rememberKey ? loadRememberedKey(provider) : "") || devKey(provider);
}

const PROMPT_KEY = "cms.reviewPrompt.v1";

/** The review prompt: the person's edited version if they saved one, else the default. */
export function loadReviewPrompt(): string {
  return storage()?.getItem(PROMPT_KEY) || DEFAULT_REVIEW_PROMPT;
}

/** Saving the default (or an empty prompt) clears the override, so future default improvements apply. */
export function saveReviewPrompt(prompt: string): void {
  if (!prompt.trim() || prompt === DEFAULT_REVIEW_PROMPT) storage()?.removeItem(PROMPT_KEY);
  else storage()?.setItem(PROMPT_KEY, prompt);
}
