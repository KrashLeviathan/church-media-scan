import { useEffect, useState } from "react";
import { buildShareUrl, reportToText, type SharePayload } from "../lib/share";

type Status = { kind: "idle" } | { kind: "done"; message: string } | { kind: "error"; message: string };

export function ShareBar({ payload }: { payload: SharePayload }) {
  const [url, setUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  useEffect(() => {
    let cancelled = false;
    buildShareUrl(payload).then(
      (u) => !cancelled && setUrl(u),
      () => !cancelled && setStatus({ kind: "error", message: "Couldn't create a share link." }),
    );
    return () => {
      cancelled = true;
    };
  }, [payload]);

  const title = `${payload.report.media.title}: a parent's guide`;
  const text = url ? reportToText(payload.report, url) : "";
  const canNativeShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  async function copy(value: string, message: string) {
    try {
      await navigator.clipboard.writeText(value);
      setStatus({ kind: "done", message });
    } catch {
      setStatus({ kind: "error", message: "Couldn't copy. Select the link below and copy it." });
    }
  }

  async function nativeShare() {
    if (!url) return;
    try {
      await navigator.share({ title, text: reportToText(payload.report), url });
    } catch (e) {
      if ((e as Error).name !== "AbortError") setStatus({ kind: "error", message: "Sharing failed." });
    }
  }

  return (
    <section className="card share" aria-label="Share this guide">
      <h2>Share with your spouse or a friend</h2>
      <div className="share-buttons">
        {canNativeShare && (
          <button type="button" onClick={nativeShare} disabled={!url}>
            Share…
          </button>
        )}
        <button type="button" className={canNativeShare ? "secondary" : ""} disabled={!url} onClick={() => url && copy(url, "Link copied!")}>
          Copy link
        </button>
        <button type="button" className="secondary" disabled={!url} onClick={() => copy(text, "Summary copied!")}>
          Copy as text
        </button>
        {url && (
          <a className="button secondary" href={`mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(text)}`}>
            Email
          </a>
        )}
      </div>
      {url && <input className="share-url" readOnly value={url} aria-label="Share link" data-testid="share-url" onFocus={(e) => e.target.select()} />}
      <p className="hint" aria-live="polite">
        {status.kind !== "idle" ? status.message : "The whole guide is inside the link itself; nothing is stored on a server."}
      </p>
    </section>
  );
}
