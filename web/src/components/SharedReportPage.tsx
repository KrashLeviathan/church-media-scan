import { useEffect, useState } from "react";
import { initAccount, managedAi, useAccount } from "../lib/account";
import { canRunAi, startAiRun } from "../lib/ai";
import { useFeatures } from "../lib/features";
import { initialKey, loadPrefs } from "../lib/settings";
import { GuideError, keepGuide, openGuide, type SavedRef } from "../lib/saved";
import { refreshScans } from "../lib/scans";
import { isQuick } from "../lib/schema";
import { decodeShareFragment, shareTitle, type SharePayload } from "../lib/share";
import { FeedbackCard } from "./FeedbackCard";
import { Header } from "./Header";
import { CameraIcon, HeartIcon, InfoIcon } from "./Icons";
import { ReportView } from "./ReportView";
import { ShareBar } from "./ShareBar";
import { usePageTitle } from "../lib/title";

type State =
  | { kind: "loading" }
  | { kind: "ok"; payload: SharePayload; saved: SavedRef | null }
  | { kind: "invalid" }
  | { kind: "gone"; message: string };

/**
 * A guide opened from a link: /r/<key> for a saved guide (fetched from the server while it lasts), or
 * /r#<packed guide> for older links and guides that couldn't be saved (decoded in the browser).
 * A saved guide someone else made is added to the opener's history, so they can find it again.
 */
export function SharedReportPage({ id }: { id?: string }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const account = useAccount();
  const [kept, setKept] = useState<{ added: boolean; mine: boolean } | null>(null);
  const [keepFailed, setKeepFailed] = useState(false);
  const opened = state.kind === "ok" && !!state.saved;
  const signedIn = account.status === "signedIn";
  // Who is reading: a change (signing in or out, or as someone else) reloads what depends on it.
  const viewer = signedIn ? account.email : null;
  // Follow-up questions: with the included AI, or a key saved on this device (a key kept only in
  // memory doesn't outlive the scan page). A self-contained link (/r#...) doesn't sign in, so there
  // it's what's on for guests, with a saved key.
  const features = useFeatures(id ? account : { status: "signedOut" });
  const [prefs] = useState(loadPrefs);
  const [apiKey] = useState(() => initialKey(prefs, prefs.provider));
  const managed = managedAi(account);
  const included = managed && prefs.useIncluded ? managed : null;
  const followUps =
    features?.followUps && canRunAi(included, apiKey) ? { config: features.followUps, start: () => startAiRun(included, prefs, apiKey), signedIn } : undefined;
  usePageTitle(
    state.kind === "ok"
      ? shareTitle(state.payload.report)
      : state.kind === "loading"
        ? "Opening a shared guide"
        : state.kind === "invalid"
          ? "This link doesn't work"
          : "Guide not available",
  );

  useEffect(() => {
    if (id) initAccount();
  }, [id]);

  // Once we know who is reading (signed in, or a guest on this browser), add it to their history.
  useEffect(() => {
    if (!id || !opened || account.status === "loading") return;
    let cancelled = false;
    keepGuide(id, signedIn).then(
      (r) => {
        // Opening one's own guide marks a background scan's result as seen: the menu's badge goes.
        if (r.mine) void refreshScans();
        if (!cancelled) setKept(r);
      },
      () => !cancelled && setKeepFailed(true), // Not being listed doesn't stop anyone reading the guide.
    );
    return () => {
      cancelled = true;
    };
  }, [id, opened, account.status, signedIn, viewer]);

  useEffect(() => {
    if (id) {
      const controller = new AbortController();
      openGuide(id, controller.signal).then(
        ({ payload, ...saved }) => setState({ kind: "ok", payload, saved }),
        (e: unknown) => {
          if (controller.signal.aborted) return;
          if (e instanceof GuideError && e.status === 404) setState({ kind: "gone", message: e.message });
          else if (e instanceof GuideError && e.status === 422) setState({ kind: "invalid" });
          else setState({ kind: "gone", message: "Couldn't open this guide. Check your connection and try again." });
        },
      );
      return () => controller.abort();
    }
    const load = () =>
      decodeShareFragment(window.location.hash).then((payload) =>
        setState(payload ? { kind: "ok", payload, saved: null } : { kind: "invalid" }),
      );
    void load();
    window.addEventListener("hashchange", load);
    return () => window.removeEventListener("hashchange", load);
  }, [id]);

  return (
    <div className="app">
      <Header account={id ? account : undefined} />
      <main id="main" tabIndex={-1}>
        {state.kind === "loading" && (
          <section className="card busy" aria-live="polite">
            <div className="orb" aria-hidden="true" />
            <p className="busy-label">Opening shared guide…</p>
          </section>
        )}
        {state.kind === "invalid" && (
          <section className="card">
            <h1>This link doesn't work</h1>
            <p>It may have been cut off when it was copied. Ask the sender to share it again.</p>
          </section>
        )}
        {state.kind === "gone" && (
          <section className="card">
            <h1>This guide isn't available</h1>
            <p>{state.message}</p>
          </section>
        )}
        {state.kind === "ok" && (
          <>
            {/* A saved guide says how long it lasts under its bottom line, and the note below says it's in their History. */}
            {!state.saved && (
              <p className="shared-banner">
                <HeartIcon size={16} />
                <span>Someone shared this guide with you.</span>
              </p>
            )}
            {(!state.saved || (kept ? !kept.mine : keepFailed)) && (
              <p className="shared-note" data-testid="shared-note">
                <InfoIcon size={15} />
                <span>
                  {kept && !kept.mine ? (
                    <span data-testid="in-history">
                      This guide was created by another user and is available in <a href="/history">your History</a> until
                      it expires.
                    </span>
                  ) : (
                    "Whoever shared this link made the guide with AI."
                  )}{" "}
                  Media Scan doesn't check shared guides, so take care with any links in it.
                </span>
              </p>
            )}
            <ReportView
              report={state.payload.report}
              generatedAt={state.payload.generatedAt}
              model={state.payload.model}
              level={state.payload.level}
              expiresAt={state.saved?.expiresAt}
              followUps={followUps}
            />
            {state.saved && <ShareBar payload={state.payload} save={{ status: "saved", ref: state.saved }} justMade={false} />}
            {state.saved && <FeedbackCard guideId={state.saved.id} quick={isQuick(state.payload.report)} signedIn={signedIn} />}
          </>
        )}
        <div className="actions center">
          <a className="button" href="/">
            <CameraIcon size={18} />
            Scan your own
          </a>
        </div>
      </main>
    </div>
  );
}
