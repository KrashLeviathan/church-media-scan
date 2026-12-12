import { useEffect, useState } from "react";
import { formatDate, GuideError, openGuide, type SavedRef } from "../lib/saved";
import { decodeShareFragment, type SharePayload } from "../lib/share";
import { Header } from "./Header";
import { CameraIcon, ClockIcon, HeartIcon } from "./Icons";
import { ReportView } from "./ReportView";
import { ShareBar } from "./ShareBar";

type State =
  | { kind: "loading" }
  | { kind: "ok"; payload: SharePayload; saved: SavedRef | null }
  | { kind: "invalid" }
  | { kind: "gone"; message: string };

/**
 * A guide opened from a link: /r/<key> for a saved guide (fetched from the server while it lasts), or
 * /r#<packed guide> for older links and guides that couldn't be saved (decoded in the browser).
 */
export function SharedReportPage({ id }: { id?: string }) {
  const [state, setState] = useState<State>({ kind: "loading" });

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
      <Header />
      <main>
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
            {state.saved ? (
              <p className="shared-banner">
                <ClockIcon size={16} />
                <span>This link works until {formatDate(state.saved.expiresAt)}.</span>
              </p>
            ) : (
              <p className="shared-banner">
                <HeartIcon size={16} />
                <span>Someone shared this guide with you.</span>
              </p>
            )}
            <ReportView report={state.payload.report} generatedAt={state.payload.generatedAt} model={state.payload.model} />
            {state.saved && <ShareBar payload={state.payload} save={{ status: "saved", ref: state.saved }} justMade={false} />}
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
