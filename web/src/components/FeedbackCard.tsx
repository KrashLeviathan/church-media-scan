import { useId, useState, type FormEvent } from "react";
import { track } from "../lib/analytics";
import { sendFeedback, type FeedbackReason, type GuideFeedback } from "../lib/saved";
import { ThumbDownIcon, ThumbUpIcon } from "./Icons";
import { alertId, InlineAlert } from "./InlineAlert";

const REASONS: { id: FeedbackReason; label: string }[] = [
  { id: "wrong_title", label: "Wrong title" },
  { id: "missed", label: "Missed something" },
  { id: "inaccurate", label: "Got something wrong" },
  { id: "slow", label: "Too slow" },
  { id: "other", label: "Something else" },
];

const MAX_COMMENT = 1000;

type Sent = "none" | "rating" | "details";

/**
 * "Was this helpful?" under a saved guide or quick check. A thumb is sent at once; reasons (for a
 * thumbs down) and a comment can follow. Anonymous, one per person per guide: sending again changes it.
 * Admins see it on /admin → Performance, with a link to the guide.
 */
export function FeedbackCard({ guideId, quick, signedIn }: { guideId: string; quick: boolean; signedIn: boolean }) {
  const [rating, setRating] = useState<GuideFeedback["rating"] | null>(null);
  const [reasons, setReasons] = useState<FeedbackReason[]>([]);
  const [comment, setComment] = useState("");
  const [sent, setSent] = useState<Sent>("none");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; id: number } | null>(null);
  const id = useId();

  async function send(next: GuideFeedback, what: Sent) {
    setBusy(true);
    setError(null);
    try {
      await sendFeedback(guideId, next, signedIn);
      setSent(what);
      track("guide_feedback", { rating: next.rating, quick, details: what === "details" });
    } catch (e) {
      setError({ message: e instanceof Error ? e.message : "Couldn't send that. Try again.", id: alertId() });
    } finally {
      setBusy(false);
    }
  }

  function rate(r: GuideFeedback["rating"]) {
    setRating(r);
    if (r === "up") setReasons([]);
    void send({ rating: r }, "rating");
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!rating) return;
    void send({ rating, reasons: rating === "down" ? reasons : [], comment: comment.trim() }, "details");
  }

  const toggle = (r: FeedbackReason) => setReasons((rs) => (rs.includes(r) ? rs.filter((x) => x !== r) : [...rs, r]));

  return (
    <section className="card feedback" aria-labelledby={`${id}-h`} data-testid="feedback">
      <div className="feedback-head">
        <h2 id={`${id}-h`}>Was this {quick ? "quick check" : "guide"} helpful?</h2>
        <div className="feedback-thumbs" role="group" aria-label="Rate it">
          <button type="button" className="secondary" aria-pressed={rating === "up"} disabled={busy} onClick={() => rate("up")}>
            <ThumbUpIcon size={18} />
            Yes
          </button>
          <button type="button" className="secondary" aria-pressed={rating === "down"} disabled={busy} onClick={() => rate("down")}>
            <ThumbDownIcon size={18} />
            Not really
          </button>
        </div>
      </div>

      {rating && sent !== "details" && (
        <form className="feedback-more" onSubmit={submit}>
          {rating === "down" && (
            <fieldset>
              <legend>What was off? <span className="muted">(optional)</span></legend>
              <div className="chips">
                {REASONS.map((r) => (
                  <label key={r.id} className="chip">
                    <input type="checkbox" checked={reasons.includes(r.id)} onChange={() => toggle(r.id)} />
                    {r.label}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <label htmlFor={`${id}-comment`}>
            {rating === "down" ? "Tell us more" : "Anything to add?"} <span className="muted">(optional)</span>
          </label>
          <textarea
            id={`${id}-comment`}
            rows={3}
            maxLength={MAX_COMMENT}
            value={comment}
            placeholder={rating === "down" ? "e.g. It missed the language in season 2" : "e.g. Just what I needed"}
            onChange={(e) => setComment(e.target.value)}
          />
          <div className="actions tight">
            <button type="submit" disabled={busy || (reasons.length === 0 && !comment.trim())}>
              {busy ? "Sending…" : "Send"}
            </button>
          </div>
        </form>
      )}

      {error && <InlineAlert key={error.id}>{error.message}</InlineAlert>}
      <p className={`hint${sent !== "none" ? " ok" : ""}`} role="status" data-testid="feedback-status">
        {sent === "details"
          ? "Thank you! Your feedback helps make the guides better."
          : sent === "rating"
            ? "Thanks! Add a detail or two if you like."
            : "Anonymous. Site admins see your answer with this guide, so they can check it."}
      </p>
    </section>
  );
}
