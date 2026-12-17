import type { ProviderId } from "./providers";

/**
 * "Included AI" mode: the provider code runs exactly as with a person's own key, but its requests
 * go to our AI proxy (functions/src/aiProxy.ts) with the person's sign-in token instead of a key.
 * The proxy checks access and adds the real key, which never reaches the browser.
 *
 * In production the proxy is called at its Cloud Functions URL (set at build time in
 * VITE_AI_PROXY_URL), because a guide takes longer than Firebase Hosting lets a rewrite run.
 * Locally it goes through the /api/ai rewrite.
 */
export const AI_PROXY_URL = (import.meta.env.VITE_AI_PROXY_URL || "/api/ai").replace(/\/+$/, "");

/** Stands in for an API key, which the providers' client code expects. Never sent anywhere. */
export const MANAGED_KEY_PLACEHOLDER = "included-ai-key";

const PROVIDER_ORIGINS: Record<ProviderId, string> = {
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com",
  gemini: "https://generativelanguage.googleapis.com",
};

/** Headers that carry a provider key; the proxy adds the real one. */
const KEY_HEADERS = ["x-api-key", "x-goog-api-key", "authorization", "anthropic-dangerous-direct-browser-access"];

export interface ManagedClient {
  fetch: typeof fetch;
  /** The proxy's own explanation, if it refused the latest request (no access, daily limit, the provider failed, ...). */
  lastError(): string | null;
  /**
   * Whether another model might get past the latest failure: yes when the provider failed it, no
   * when the proxy itself refused it (no access, the daily or spending limit, switched off, too large).
   */
  canFallBack(): boolean;
  /** Follow-up questions left for the guide after the latest request, when the proxy said (x-cms-followups-left). */
  followUpsLeft(): number | null;
}

/** The proxy's error codes that mean the provider, not the proxy, failed the request. */
const PROVIDER_FAILURES = new Set(["upstream_error", "upstream_unreachable", "bad_request"]);

export function createManagedClient(
  provider: ProviderId,
  getToken: () => Promise<string>,
  baseFetch: typeof fetch = (...args) => fetch(...args),
  proxyUrl = AI_PROXY_URL,
): ManagedClient {
  let lastError: string | null = null;
  let lastCode: string | null = null;
  let followUpsLeft: number | null = null;

  const managedFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.origin !== PROVIDER_ORIGINS[provider]) throw new Error("Unexpected request in included-AI mode.");
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    for (const h of KEY_HEADERS) headers.delete(h);
    headers.set("Authorization", `Bearer ${await getToken()}`);
    // Only the latest answer counts: a busy provider's message shouldn't outlive a retry that worked.
    lastError = null;
    lastCode = null;
    const res = await baseFetch(`${proxyUrl}/${provider}${url.pathname}${url.search}`, { ...init, headers });
    lastCode = res.headers.get("x-cms-error");
    const left = res.headers.get("x-cms-followups-left");
    if (left !== null && /^\d+$/.test(left)) followUpsLeft = Number(left);
    if (lastCode) {
      const body = (await res.clone().json().catch(() => null)) as { error?: { message?: unknown } } | null;
      lastError = typeof body?.error?.message === "string" ? body.error.message : "The included AI couldn't handle this request.";
    }
    return res;
  };

  return {
    fetch: managedFetch as typeof fetch,
    lastError: () => lastError,
    canFallBack: () => lastCode === null || PROVIDER_FAILURES.has(lastCode),
    followUpsLeft: () => followUpsLeft,
  };
}
