import { useEffect, useState } from "react";
import { decodeShareFragment, type SharePayload } from "../lib/share";
import { Header } from "./Header";
import { ReportView } from "./ReportView";

export function SharedReportPage() {
  const [state, setState] = useState<{ kind: "loading" } | { kind: "ok"; payload: SharePayload } | { kind: "invalid" }>({
    kind: "loading",
  });

  useEffect(() => {
    const load = () =>
      decodeShareFragment(window.location.hash).then((payload) => setState(payload ? { kind: "ok", payload } : { kind: "invalid" }));
    void load();
    window.addEventListener("hashchange", load);
    return () => window.removeEventListener("hashchange", load);
  }, []);

  return (
    <div className="app">
      <Header />
      <main>
        {state.kind === "loading" && <p className="muted">Opening shared guide…</p>}
        {state.kind === "invalid" && (
          <section className="card">
            <h1>This link doesn't work</h1>
            <p>It may have been cut off when it was copied. Ask the sender to share it again.</p>
          </section>
        )}
        {state.kind === "ok" && (
          <>
            <p className="shared-banner">Someone shared this guide with you.</p>
            <ReportView report={state.payload.report} generatedAt={state.payload.generatedAt} model={state.payload.model} />
          </>
        )}
        <div className="actions">
          <a className="button" href="/">
            Scan your own
          </a>
        </div>
      </main>
    </div>
  );
}
