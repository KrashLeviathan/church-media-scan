import { useEffect, useState } from "react";
import { buildShareUrl, reportToText, type SharePayload } from "../lib/share";
import { CopyIcon, LinkIcon, MailIcon, ShareIcon } from "./Icons";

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
  const meta = { model: payload.model, generatedAt: payload.generatedAt };
  const text = url ? reportToText(payload.report, url, meta) : "";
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
      await navigator.share({ title, text: reportToText(payload.report, undefined, meta), url });
    } catch (e) {
      if ((e as Error).name !== "AbortError") setStatus({ kind: "error", message: "Sharing failed." });
    }
  }

  return (
    <section className="card share" aria-label="Share this guide">
      <div className="card-head">
        <span className="card-icon gold">
          <ShareIcon />
        </span>
        <h2>Share with your spouse or a friend</h2>
      </div>
      <div className="share-buttons">
        {canNativeShare && (
          <button type="button" onClick={nativeShare} disabled={!url}>
            <ShareIcon size={17} />
            Share…
          </button>
        )}
        <button
          type="button"
          className={canNativeShare ? "secondary" : ""}
          disabled={!url}
          onClick={() => url && copy(url, "Link copied!")}
        >
          <LinkIcon size={17} />
          Copy link
        </button>
        <button type="button" className="secondary" disabled={!url} onClick={() => copy(text, "Guide copied!")}>
          <CopyIcon size={17} />
          Copy as text
        </button>
        {url && (
          <a
            className="button secondary"
            href={`mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(text)}`}
          >
            <MailIcon size={17} />
            Email
          </a>
        )}
      </div>
      {url && (
        <input
          className="share-url"
          readOnly
          value={url}
          aria-label="Share link"
          data-testid="share-url"
          onFocus={(e) => e.target.select()}
        />
      )}
      <p className={`hint ${status.kind === "done" ? "ok" : status.kind === "error" ? "err" : ""}`} aria-live="polite">
        {status.kind !== "idle"
          ? status.message
          : "The whole guide is inside the link itself; nothing is stored on a server."}
      </p>
    </section>
  );
}
