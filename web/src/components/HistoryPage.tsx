import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { initAccount, useAccount } from "../lib/account";
import { isQuickLevel, LEVEL_INFO, LEVELS } from "../lib/routing";
import { claimGuestGuides, deleteGuide, expiresIn, formatDate, guideUrl, listGuides, RETENTION_DAYS, type GuideSummary } from "../lib/saved";
import { SignInButton } from "./AccountMenu";
import { TYPE_LABEL } from "./ReportParts";
import { Header } from "./Header";
import { AlertIcon, CameraIcon, ClockIcon, CopyIcon, MEDIA_ICON, SearchIcon, TrashIcon } from "./Icons";
import { alertId, InlineAlert } from "./InlineAlert";
import { usePageTitle } from "../lib/title";
import { DEFAULT_REVIEW_PROMPT } from "../lib/prompts";
import { dismissScan, isActive, isGuideLevel, newResults, retryScan, statusText, useScans, type ScanView } from "../lib/scans";
import { loadReviewPrompt } from "../lib/settings";

type Kind = "all" | "quick" | "full";

type State = { kind: "loading" } | { kind: "ok"; guides: GuideSummary[] } | { kind: "error"; message: string };

/**
 * /history: the guides this person saved in the last 30 days. Signed in, that's their account's
 * guides from any device (guides saved on this browser before signing in are moved into the account);
 * signed out, the ones saved on this browser.
 */
export function HistoryPage() {
  usePageTitle("History");
  const account = useAccount();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [notice, setNotice] = useState<string | null>(null);
  // What a button in a guide's row did (copied, or couldn't copy or delete), shown in that row, next to the button.
  const [rowNotice, setRowNotice] = useState<{ guideId: string; text: string; announce?: string; ok: boolean; id: number } | null>(null);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<Kind>("all");
  const signedIn = account.status === "signedIn";
  // Who is reading: a change (signing in or out, or as someone else) reloads what depends on it.
  const viewer = signedIn ? account.email : null;
  // Background scans: running and failed ones get rows of their own; finished ones not opened yet are "New".
  const scans = useScans(account);
  const pending = useMemo(() => scans?.filter((s) => isActive(s.status) || s.status === "failed") ?? [], [scans]);
  const fresh = useMemo(() => new Set(newResults(scans).map((s) => s.guideId)), [scans]);
  const [reload, setReload] = useState(0);
  /** Guides a finished scan made that the list was reloaded for once already (one that's gone stays gone). */
  const lookedFor = useRef(new Set<string>());

  useEffect(initAccount, []);

  useEffect(() => {
    if (account.status === "loading") return;
    let cancelled = false;
    setState({ kind: "loading" });
    (async () => {
      if (signedIn) await claimGuestGuides().catch(() => 0);
      return listGuides(signedIn);
    })().then(
      (guides) => !cancelled && setState({ kind: "ok", guides }),
      (e: unknown) => !cancelled && setState({ kind: "error", message: e instanceof Error ? e.message : "Couldn't load your guides." }),
    );
    return () => {
      cancelled = true;
    };
    // Reload when someone signs in or out (or as someone else), or a scan finishes while this page is open.
  }, [account.status, signedIn, viewer, reload]);

  // A scan finished since the list was loaded: load it again, so its guide is in it.
  useEffect(() => {
    if (state.kind !== "ok") return;
    const missing = [...fresh].filter((id): id is string => !!id && !lookedFor.current.has(id) && !state.guides.some((g) => g.id === id));
    if (missing.length === 0) return;
    missing.forEach((id) => lookedFor.current.add(id));
    setReload((n) => n + 1);
  }, [fresh, state]);

  const guides = useMemo(() => (state.kind === "ok" ? state.guides : []), [state]);
  const counts = useMemo(() => {
    const quick = guides.filter((g) => g.kind === "quick").length;
    return { all: guides.length, quick, full: guides.length - quick };
  }, [guides]);
  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return guides.filter((g) => {
      if (kind === "quick" && g.kind !== "quick") return false;
      if (kind === "full" && g.kind === "quick") return false;
      // Title and author, plus the year, the kind of media and the tier ("movie 2019", "deep guide").
      const tier = g.level && LEVELS.includes(g.level) ? LEVEL_INFO[g.level].name : "";
      const text = [g.title, g.creator, g.year, TYPE_LABEL[g.mediaType] ?? "", tier, g.kind === "quick" ? "quick check" : "full guide"].join(" ").toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [guides, query, kind]);

  async function remove(g: GuideSummary) {
    const question = g.shared
      ? `Remove “${g.title}” from your list? It stays available to whoever shared it.`
      : `Delete the guide for “${g.title}”? Its share link will stop working, for everyone you sent it to.`;
    if (!window.confirm(question)) return;
    setNotice(null);
    setRowNotice(null);
    try {
      await deleteGuide(g.id, signedIn);
      setState((s) => (s.kind === "ok" ? { kind: "ok", guides: s.guides.filter((x) => x.id !== g.id) } : s));
      setNotice(g.shared ? `Removed “${g.title}” from your list.` : `Deleted “${g.title}”.`);
    } catch (e) {
      setRowNotice({ guideId: g.id, text: e instanceof Error ? e.message : "Couldn't delete it. Try again.", ok: false, id: alertId() });
    }
  }

  async function retry(scan: ScanView) {
    setNotice(null);
    setRowNotice(null);
    const prompt = loadReviewPrompt();
    try {
      await retryScan(scan.id, isGuideLevel(scan.level) && prompt !== DEFAULT_REVIEW_PROMPT ? prompt : undefined);
    } catch (e) {
      setRowNotice({ guideId: scan.id, text: e instanceof Error ? e.message : "Couldn't start it again. Try again.", ok: false, id: alertId() });
    }
  }

  async function dismiss(scan: ScanView) {
    setNotice(null);
    setRowNotice(null);
    try {
      await dismissScan(scan.id);
    } catch (e) {
      setRowNotice({ guideId: scan.id, text: e instanceof Error ? e.message : "Couldn't dismiss it. Try again.", ok: false, id: alertId() });
    }
  }

  async function copy(g: GuideSummary) {
    setNotice(null);
    try {
      await navigator.clipboard.writeText(guideUrl(g.id));
      setRowNotice({ guideId: g.id, text: "Link copied.", announce: `Link to “${g.title}” copied.`, ok: true, id: alertId() });
    } catch {
      setRowNotice({ guideId: g.id, text: "Couldn't copy. Open the guide and copy its link from there.", ok: false, id: alertId() });
    }
  }

  return (
    <div className="app">
      <Header account={account} />
      <main id="main" tabIndex={-1}>
        <section className="card history">
          <div className="card-head">
            <span className="card-icon gold">
              <ClockIcon />
            </span>
            <h1>Your guides</h1>
          </div>
          <p className="muted">
            Guides you create—or open from a shared link—stay here for {RETENTION_DAYS} days. This list is private,
            though anyone with a guide's link can view that specific guide.
          </p>

          {account.status === "signedOut" && (
            <div className="access-note" data-testid="guest-history-note">
              <p>
                You're not signed in, so this list belongs to this browser. Sign in with Google to keep your guides with
                your account and see them on any device. Guides saved here move into your account when you sign in.
              </p>
              <SignInButton />
            </div>
          )}

          {/* Always mounted, so screen readers announce what goes in; a row's "Link copied" is only read out from here. */}
          <p className={notice ? "hint ok" : "visually-hidden"} role="status">
            {notice ?? (rowNotice?.ok ? rowNotice.announce : "")}
          </p>

          {(
            [
              ["In progress", pending.filter((scan) => isActive(scan.status)), "scan-list"],
              ["Didn't finish", pending.filter((scan) => !isActive(scan.status)), "scan-failed-list"],
            ] as const
          ).map(
            ([heading, rows, testId]) =>
              rows.length > 0 && (
                <Fragment key={testId}>
                  <h2 className="history-subhead">{heading}</h2>
                  <ul className="history-list scans" data-testid={testId}>
                    {rows.map((scan) => (
                      <ScanRow key={scan.id} scan={scan} onRetry={() => void retry(scan)} onDismiss={() => void dismiss(scan)}>
                        {rowNotice?.guideId === scan.id && (
                          <div className="row-alert">
                            <InlineAlert key={rowNotice.id} testId="history-row-notice">
                              {rowNotice.text}
                            </InlineAlert>
                          </div>
                        )}
                      </ScanRow>
                    ))}
                  </ul>
                </Fragment>
              ),
          )}
          {pending.length > 0 && state.kind === "ok" && state.guides.length > 0 && <h2 className="history-subhead">Saved</h2>}

          {state.kind === "loading" && <p className="muted">Loading…</p>}
          {state.kind === "error" && (
            <div className="alert" role="alert">
              <AlertIcon size={18} />
              <span>{state.message}</span>
            </div>
          )}
          {state.kind === "ok" && state.guides.length === 0 && <p data-testid="history-empty">No saved guides yet.</p>}
          {state.kind === "ok" && state.guides.length > 0 && (
            <div className="people-tools history-tools">
              <div className="search-field">
                <SearchIcon size={18} />
                <input
                  type="search"
                  aria-label="Search your guides"
                  placeholder="Search by title, author, etc."
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              <div className="segmented" role="group" aria-label="Show">
                {(
                  [
                    ["all", `All (${counts.all})`],
                    ["quick", `Quick checks (${counts.quick})`],
                    ["full", `Full guides (${counts.full})`],
                  ] as const
                ).map(([value, label]) => (
                  <button key={value} type="button" aria-pressed={kind === value} onClick={() => setKind(value)}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {state.kind === "ok" && state.guides.length > 0 && shown.length === 0 && (
            <p className="muted" data-testid="history-no-match">
              No guides match.{" "}
              <button type="button" className="link" onClick={() => {
                  setQuery("");
                  setKind("all");
                }}>
                Show all
              </button>
            </p>
          )}
          {state.kind === "ok" && shown.length > 0 && (
            <ul className="history-list" data-testid="history-list">
              {shown.map((g) => {
                const TypeIcon = MEDIA_ICON[g.mediaType] ?? MEDIA_ICON.other;
                return (
                  <li key={g.id}>
                    <span className="card-icon" aria-hidden="true">
                      <TypeIcon size={18} />
                    </span>
                    <div className="history-main">
                      <a className="history-title" href={`/r/${g.id}`}>
                        {g.title}
                      </a>
                      {(g.shared || g.kind === "quick" || g.level || fresh.has(g.id)) && (
                        <span className="tags">
                          {fresh.has(g.id) && (
                            <span className="tag new" data-testid="history-new">
                              New
                            </span>
                          )}
                          {g.level && LEVELS.includes(g.level) ? (
                            <span className={`tag ${isQuickLevel(g.level) ? "quick" : "full"}`} data-testid="history-level" title={`Thoroughness: ${LEVEL_INFO[g.level].name}`}>
                              {LEVEL_INFO[g.level].name}
                            </span>
                          ) : (
                            g.kind === "quick" && <span className="tag quick">Quick check</span>
                          )}
                          {g.shared && <span className="tag">Shared with you</span>}
                        </span>
                      )}
                      <span className="muted">
                        {[g.creator, g.year].filter(Boolean).join(" · ")}
                        {g.creator || g.year ? " · " : ""}
                        {formatDate(g.shared ? g.addedAt : g.createdAt)} ·{" "}
                        <span className="nowrap">Expires {expiresIn(g.expiresAt)}</span>
                      </span>
                    </div>
                    <div className="history-actions">
                      <button type="button" className="ghost" onClick={() => void copy(g)} aria-label={`Copy link to ${g.title}`}>
                        <CopyIcon size={16} />
                      </button>
                      <button
                        type="button"
                        className="ghost"
                        onClick={() => void remove(g)}
                        aria-label={g.shared ? `Remove ${g.title} from your list` : `Delete ${g.title}`}
                      >
                        <TrashIcon size={16} />
                      </button>
                    </div>
                    {rowNotice?.guideId === g.id && (
                      <div className="row-alert">
                        {rowNotice.ok ? (
                          <p className="hint ok" data-testid="history-row-notice">
                            {rowNotice.text}
                          </p>
                        ) : (
                          <InlineAlert key={rowNotice.id} testId="history-row-notice">
                            {rowNotice.text}
                          </InlineAlert>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        <div className="actions center">
          <a className="button" href="/">
            <CameraIcon size={18} />
            Scan something
          </a>
        </div>
      </main>
    </div>
  );
}

/** "4:05 PM" today, else the date. */
function startedAt(iso: string): string {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : formatDate(iso);
}

/** A background scan in History: still running (open it to follow along), or failed (why, and what to do). */
function ScanRow({ scan, onRetry, onDismiss, children }: { scan: ScanView; onRetry: () => void; onDismiss: () => void; children?: ReactNode }) {
  const TypeIcon = MEDIA_ICON[scan.mediaType] ?? MEDIA_ICON.other;
  const running = isActive(scan.status);
  const title = scan.title || "Your quick check";
  return (
    <li data-testid="scan-row" data-status={scan.status}>
      <span className="card-icon" aria-hidden="true">
        <TypeIcon size={18} />
      </span>
      <div className="history-main">
        {running ? (
          <a className="history-title" href={`/?scan=${scan.id}`}>
            {title}
          </a>
        ) : (
          <span className="history-title">{title}</span>
        )}
        <span className="tags">
          {LEVELS.includes(scan.level) && <span className={`tag ${isQuickLevel(scan.level) ? "quick" : "full"}`}>{LEVEL_INFO[scan.level].name}</span>}
          <span className={`tag ${running ? "running" : "failed"}`}>
            {running && <span className="spinner" aria-hidden="true" />}
            {statusText(scan)}
          </span>
        </span>
        <span className="muted">
          {running ? `Started at ${startedAt(scan.createdAt)}. It'll be listed below when it's ready.` : scan.error}
        </span>
      </div>
      {!running && (
        <div className="history-actions">
          {scan.canRetry && (
            <button type="button" className="secondary small" onClick={onRetry}>
              Try again
            </button>
          )}
          <button type="button" className="link" onClick={onDismiss} aria-label={`Dismiss ${title}`}>
            Dismiss
          </button>
        </div>
      )}
      {children}
    </li>
  );
}
