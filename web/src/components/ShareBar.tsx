import { useState } from "react";
import { formatDate, guideUrl, RETENTION_DAYS, type SaveState } from "../lib/saved";
import { reportToText, shareTitle, type SharePayload } from "../lib/share";
import { track } from "../lib/analytics";
import { CopyIcon, LinkIcon, MailIcon, RetryIcon, ShareIcon } from "./Icons";

type Status = { kind: "idle" } | { kind: "done"; message: string } | { kind: "error"; message: string };

/**
 * Share buttons for a guide. A saved guide is shared by its short link (/r/<key>). Until it is saved
 * there is no link: the guide can still be copied, emailed or shared as plain text, and if saving
 * failed, `onRetry` tries again.
 */
export function ShareBar({
  payload,
  save,
  justMade = true,
  onRetry,
}: {
  payload: SharePayload;
  save: SaveState;
  justMade?: boolean;
  onRetry?: () => void;
}) {
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const url = save.status === "saved" ? guideUrl(save.ref.id) : null;

  const title = shareTitle(payload.report);
  const meta = { model: payload.model, generatedAt: payload.generatedAt, level: payload.level };
  const text = reportToText(payload.report, url ?? undefined, meta);
  const canNativeShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  async function copy(value: string, message: string, method: string) {
    track("share", { method });
    try {
      await navigator.clipboard.writeText(value);
      setStatus({ kind: "done", message });
    } catch {
      setStatus({ kind: "error", message: "Couldn't copy. Select the link below and copy it." });
    }
  }

  async function nativeShare() {
    track("share", { method: "native" });
    try {
      // With a link, the share sheet adds it; without one, the guide goes as text alone.
      await navigator.share({ title, text: reportToText(payload.report, undefined, meta), ...(url ? { url } : {}) });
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
          <button type="button" onClick={nativeShare} disabled={save.status === "saving"}>
            <ShareIcon size={17} />
            Share…
          </button>
        )}
        <button
          type="button"
          className={canNativeShare ? "secondary" : ""}
          disabled={!url}
          onClick={() => url && copy(url, "Link copied!", "copy_link")}
        >
          <LinkIcon size={17} />
          Copy link
        </button>
        <button type="button" className="secondary" disabled={save.status === "saving"} onClick={() => copy(text, "Guide copied!", "copy_text")}>
          <CopyIcon size={17} />
          Copy as text
        </button>
        {save.status !== "saving" && (
          <a
            className="button secondary"
            href={`mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(text)}`}
            onClick={() => track("share", { method: "email" })}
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
      <p className={`hint ${status.kind === "done" ? "ok" : status.kind === "error" ? "err" : ""}`} aria-live="polite" data-testid="share-status">
        {status.kind !== "idle" ? (
          status.message
        ) : save.status === "saving" ? (
          "Saving your guide…"
        ) : save.status === "saved" ? (
          <>
            Saved until {formatDate(save.ref.expiresAt)}. Anyone with the link can open it until then; after{" "}
            {RETENTION_DAYS} days it's deleted.
            {justMade && (
              <>
                {" "}
                Find it again in <a href="/history">your history</a>.
              </>
            )}
          </>
        ) : (
          `${save.message} There's no link until it's saved, but you can still share the guide as text.`
        )}
      </p>
      {save.status === "failed" && onRetry && (
        <button type="button" className="secondary retry" onClick={onRetry} data-testid="retry-save">
          <RetryIcon size={17} />
          Try saving again
        </button>
      )}
    </section>
  );
}
