/** Only allow https URLs through to the client (CSP also enforces this). */
export function safeHttpsUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value.replace(/^http:\/\//i, "https://"));
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function clampText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  // Strip any HTML that catalogs sometimes include in descriptions.
  const text = value.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function stringArray(value: unknown, maxItems: number, maxLen = 120): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is string => typeof v === "string")
    .map((v) => clampText(v, maxLen))
    .filter((v): v is string => v !== null)
    .slice(0, maxItems);
}

export function parseYear(value: unknown): number | null {
  const match = typeof value === "number" ? String(value) : typeof value === "string" ? value : "";
  const year = Number.parseInt(match.slice(0, 4), 10);
  return Number.isFinite(year) && year > 1000 && year < 3000 ? year : null;
}

export async function fetchJson(
  fetchImpl: import("./types.js").FetchLike,
  url: string,
  timeoutMs: number,
): Promise<unknown> {
  const res = await fetchImpl(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { Accept: "application/json", "User-Agent": "church-media-scan/0.1 (metadata lookup)" },
  });
  if (!res.ok) throw new Error(`upstream status ${res.status}`);
  return res.json();
}
