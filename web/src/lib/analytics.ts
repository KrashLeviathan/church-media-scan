/**
 * Google Analytics (GA4), off unless the build sets VITE_GA_MEASUREMENT_ID (see docs/DEPLOYMENT.md,
 * "Google Analytics"). When it's on, the deploy also adds Google's hosts to the CSP; when it's off,
 * nothing here loads or sends anything.
 *
 * What it may see is kept narrow: no advertising or Google signals features, page addresses without
 * guide keys, queries or fragments (a share link's key opens the guide, and an older link's fragment
 * holds the whole guide), and page titles that name the page, not the title of a guide. Browsers
 * that send Global Privacy Control or Do Not Track are left out, as is local development.
 */

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

const MEASUREMENT_ID = /^G-[A-Z0-9]{4,20}$/;

/** The measurement ID this build was made with, or null when analytics is off. */
export const analyticsId: string | null = (() => {
  const id = import.meta.env.VITE_GA_MEASUREMENT_ID?.trim();
  return id && MEASUREMENT_ID.test(id) ? id : null;
})();

/** A page's address with anything that identifies a guide taken out: /r/<key> becomes /r/:guide. */
export function redactPath(path: string): string {
  const clean = path.split(/[?#]/, 1)[0]!.replace(/\/+$/, "") || "/";
  return clean.replace(/^\/r\/[^/]+$/, "/r/:guide");
}

/** Whether this browser has asked not to be tracked. */
function optedOut(): boolean {
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  return nav.globalPrivacyControl === true || navigator.doNotTrack === "1";
}

let started: boolean | null = null;

/** Loads gtag.js the first time, if analytics is on for this build and browser. */
function start(): boolean {
  if (started !== null) return started;
  started = !!analyticsId && !optedOut() && !["localhost", "127.0.0.1"].includes(window.location.hostname);
  if (!started) return false;
  window.dataLayer = window.dataLayer ?? [];
  // gtag.js reads `arguments` objects from the data layer, not arrays.
  window.gtag = function gtag() {
    // eslint-disable-next-line prefer-rest-params
    window.dataLayer!.push(arguments);
  };
  window.gtag("js", new Date());
  window.gtag("config", analyticsId, {
    send_page_view: false,
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
  });
  const script = document.createElement("script");
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(analyticsId!)}`;
  document.head.append(script);
  return true;
}

/**
 * A page view, named for the page (e.g. "History", "Guide"); also for each page of the scan flow,
 * which changes the address without loading a page. Every later event is reported against it.
 */
export function pageView(pageName: string): void {
  if (!start()) return;
  window.gtag!("set", {
    page_location: `${window.location.origin}${redactPath(window.location.pathname)}`,
    page_referrer: "",
    page_title: pageName,
  });
  window.gtag!("event", "page_view");
}

/** An event with a few plain parameters (never a title, comment, key or email). */
export function track(event: string, params: Record<string, string | number | boolean> = {}): void {
  if (started) window.gtag!("event", event, params);
}
