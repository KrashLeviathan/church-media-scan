import type { CatalogRecord } from "./lookup";
import { guidePath, type SaveState } from "./saved";
import type { Level } from "./routing";
import type { AnyReport, Identification } from "./schema";

/**
 * The scan page's steps, and how they map onto browser history.
 *
 * Each page of the flow has its own address: the scan page is "/", the confirm page "/confirm", and a
 * guide or quick check its share link, /r/<key>, once saved ("/guide" until then), so the address bar can
 * be copied. Each page also gets its own history entry, so the browser's Back and Forward buttons move
 * between them. Each entry's `history.state` holds everything needed to show its page again, so the
 * pages also come back after a reload, or on Back from another page of the site (/history, /about),
 * which loads the app afresh. An entry is only shown at its own address: "/" (the logo, the Scan link)
 * always opens the scan page, and "/confirm" without its entry (opened from a bookmark) goes to it too.
 *
 * A run in progress (identifying, checking, analyzing) has an entry too, so Back cancels it rather than
 * leaving the site. That entry records the page the run started from: when the run finishes its entry
 * is replaced by the result; when it is cancelled or fails, the app goes back to the page it came from,
 * and the run's entry, should Forward ever reach it again, shows that page.
 *
 * A background scan (included AI, see lib/scans.ts) runs on the server, so leaving its page doesn't stop
 * it: Back, a reload or closing the tab leave it running, and only its Cancel button stops it. Its entry
 * ("watching") also records the scan, so a reload, or Forward back to it, picks the scan up again.
 */

/** The slider's full-guide stops. */
export type GuideLevel = 3 | 4;

/** A step the browser can come back to. */
export type Page =
  /** `query`: the title typed into the search, which Back brings back. */
  | { name: "scan"; query?: string }
  | { name: "confirm"; identification: Identification; catalog: CatalogRecord[] | null; level: GuideLevel }
  /** `level`: the slider stop it was made at, shown on the guide and in history (absent in entries from before it was kept). */
  | { name: "report"; report: AnyReport; model: string; generatedAt: string; level?: Level; save: SaveState };

/** A background scan the page is following: enough to show it before the server has answered. */
export interface ScanRef {
  id: string;
  /** Unknown when the page was opened from History's link to a running scan (/?scan=<id>). */
  level?: Level;
  title?: string;
  typed?: boolean;
}

/** A step that waits for the AI. */
export type Busy =
  /** `typed`: from a typed title rather than a photo, which changes what the busy screen says. */
  | { name: "identifying"; typed: boolean }
  | { name: "analyzing"; identification: Identification }
  /** A quick check: identifying and answering in one step. */
  | { name: "checking"; typed: boolean }
  /** A background scan running on the server (see the note above). */
  | { name: "watching"; scan: ScanRef };

export type Step = Page | Busy;

export const isBusy = (step: Step): step is Busy =>
  step.name === "identifying" || step.name === "analyzing" || step.name === "checking" || step.name === "watching";

/** What the flow keeps in `history.state`. */
export interface NavEntry {
  flow: "scan";
  /** Tells entries apart, so a page's form starts afresh when another entry with the same step is shown. */
  key: string;
  /** The page itself or, for a run in progress, the page it started from. */
  page: Page;
  busy?: true;
  /** A busy entry's background scan, which a reload or Forward picks up again. */
  scan?: ScanRef;
  /** The photo's preview (a blob: URL, so only good in the document that made it). */
  preview: string | null;
}

let counter = 0;
export const newEntryKey = () => `${Date.now().toString(36)}.${++counter}`;

export function navEntry(key: string, page: Page, preview: string | null, busy = false, scan?: ScanRef): NavEntry {
  return { flow: "scan", key, page, preview, ...(busy ? { busy: true as const } : {}), ...(busy && scan ? { scan } : {}) };
}

/** The step to show for an entry: its background scan if it has one, else its page (see pageFor). */
export function stepFor(entry: NavEntry, known: ReadonlyMap<string, SaveState>): Step {
  return entry.busy && entry.scan && typeof entry.scan.id === "string" ? { name: "watching", scan: entry.scan } : pageFor(entry, known);
}

const PAGE_NAMES = new Set(["scan", "confirm", "report"]);

/** The flow's entry in a `history.state`, or null for anything else (a fresh visit, another app's state). */
export function readNavEntry(state: unknown): NavEntry | null {
  if (!state || typeof state !== "object") return null;
  const entry = state as Partial<NavEntry>;
  if (entry.flow !== "scan" || typeof entry.key !== "string" || !entry.page || !PAGE_NAMES.has(entry.page.name)) return null;
  return entry as NavEntry;
}

export const CONFIRM_PATH = "/confirm";
/** An unsaved guide's address. */
export const UNSAVED_GUIDE_PATH = "/guide";

/** The address of a page of the flow. A run in progress keeps the address of the page it started from. */
export function pagePath(page: Page): string {
  switch (page.name) {
    case "scan":
      return "/";
    case "confirm":
      return CONFIRM_PATH;
    case "report":
      return page.save.status === "saved" ? guidePath(page.save.ref.id) : UNSAVED_GUIDE_PATH;
  }
}

/** The flow's entry in `state`, if it belongs at `path` (as main.tsx normalizes it): otherwise the page to show is a new scan page. */
export function entryAt(state: unknown, path: string, known: ReadonlyMap<string, SaveState>): NavEntry | null {
  const entry = readNavEntry(state);
  return entry && pagePath(pageFor(entry, known)) === path ? entry : null;
}

/**
 * The page to show for an entry. A guide's entry may say it was still saving: `known` has how the save
 * ended if it ended in this document; otherwise (a reload before it finished) we can't tell, and the
 * share bar falls back to a link that carries the whole guide.
 */
export function pageFor(entry: NavEntry, known: ReadonlyMap<string, SaveState>): Page {
  const { page } = entry;
  if (page.name !== "report" || page.save.status !== "saving") return page;
  return {
    ...page,
    save: known.get(page.generatedAt) ?? { status: "failed", message: "We couldn't confirm this guide was saved." },
  };
}
