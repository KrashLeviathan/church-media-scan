import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { AiRun } from "../lib/ai";
import { track } from "../lib/analytics";
import type { FollowUpConfig } from "../lib/features";
import { followUpGuideKey, loadFollowUps, saveFollowUps, suggestedQuestions, type FollowUpEntry } from "../lib/followups";
import { startTiming } from "../lib/metrics";
import { ProviderError } from "../lib/providers";
import { LEVELS, type Level } from "../lib/routing";
import { askFollowUp } from "../lib/scan";
import { isQuick, type AnyReport } from "../lib/schema";
import { ArrowLeftIcon, QuestionIcon } from "./Icons";
import { alertId, InlineAlert } from "./InlineAlert";
import { TYPE_LABEL } from "./ReportParts";

/** What a page gives the card when follow-up questions are on for the person and there's an AI to answer. */
export interface FollowUpSetup {
  config: FollowUpConfig;
  /** Sets up one question's AI run (included AI or the person's own key). */
  start: () => AiRun;
  signedIn: boolean;
}

type Props = FollowUpSetup & {
  report: AnyReport;
  generatedAt?: string;
  /** The slider stop the guide was made at, for the admin page's timings; older guides have none. */
  level?: Level;
};

function friendlyError(e: unknown): string {
  if (e instanceof ProviderError) return e.message;
  return "Something went wrong. Please try again.";
}

/**
 * "Ask a follow-up": questions to the AI about the guide or quick check above. Each answer uses the
 * guide, the last few questions and, when the admin allows it, a quick web search. The questions and
 * answers stay in this tab (see lib/followups.ts); with the included AI, an admin can limit how many
 * questions each person asks per guide. Answers are rendered as plain text, like the guide itself.
 */
export function FollowUpCard({ report, generatedAt, level, config, start, signedIn }: Props) {
  const guide = followUpGuideKey(report, generatedAt);
  const [entries, setEntries] = useState<FollowUpEntry[]>(() => loadFollowUps(guide));
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<{ message: string; id: number } | null>(null);
  /** Questions left for this guide with the included AI, as the proxy last said; null when unknown or unlimited. */
  const [left, setLeft] = useState<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const id = useId();

  useEffect(() => () => abortRef.current?.abort(), []);

  const max = config.maxQuestionChars;
  const quick = isQuick(report);
  const kind = TYPE_LABEL[report.media.mediaType].toLowerCase();
  const closed = left === 0;
  const trimmed = question.trim();

  async function ask(text: string) {
    const q = text.trim().slice(0, max);
    if (!q || pending !== null || closed) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setError(null);
    setPending(q);
    setQuestion("");
    const run = start();
    const done =
      level && LEVELS.includes(level) ? startTiming({ phase: "followup", level, via: run.via, provider: run.settings.provider }, signedIn) : null;
    track("follow_up_ask", { quick, via: run.via });
    try {
      const { value } = await askFollowUp(
        run.settings,
        { report, guide, history: entries.map(({ question, answer }) => ({ question, answer })), question: q, maxSearches: config.maxSearches },
        controller.signal,
      );
      if (controller.signal.aborted) return done?.("cancelled");
      done?.("ok");
      const next = [...entries, { question: q, ...value }];
      setEntries(next);
      saveFollowUps(guide, next);
    } catch (e) {
      if (controller.signal.aborted) return done?.("cancelled");
      done?.("error");
      // Put the question back so it can be sent again.
      setQuestion((cur) => cur || q);
      setError({ message: run.client?.lastError() ?? friendlyError(e), id: alertId() });
    } finally {
      if (run.client) setLeft((cur) => run.client!.followUpsLeft() ?? cur);
      if (abortRef.current === controller) {
        abortRef.current = null;
        setPending(null);
      }
    }
  }

  function cancel() {
    const q = pending;
    abortRef.current?.abort();
    abortRef.current = null;
    setPending(null);
    if (q) setQuestion((cur) => cur || q);
    inputRef.current?.focus();
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void ask(question);
  }

  /** Enter sends; Shift+Enter starts a new line. */
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void ask(question);
    }
  }

  return (
    <section className="card follow-ups" aria-labelledby={`${id}-h`} data-testid="follow-ups">
      <div className="card-head">
        <span className="card-icon">
          <QuestionIcon />
        </span>
        <h2 id={`${id}-h`}>Ask a follow-up</h2>
      </div>
      <p className="hint follow-up-intro">
        Ask the AI anything else about this {kind}.{" "}
        {config.maxSearches > 0
          ? `Answers use this ${quick ? "quick check" : "guide"} and a quick web search.`
          : `Answers use this ${quick ? "quick check" : "guide"} and what the AI already knows.`}
      </p>

      {(entries.length > 0 || pending !== null) && (
        <ol className="follow-up-thread" aria-live="polite" data-testid="follow-up-thread">
          {entries.map((e, i) => (
            <li key={i}>
              <p className="follow-up-q">
                <span className="visually-hidden">You asked: </span>
                {e.question}
              </p>
              <div className={`follow-up-a${e.onTopic ? "" : " off-topic"}`} data-testid="follow-up-answer">
                <span className="visually-hidden">Answer: </span>
                {e.answer.split(/\n{2,}/).map((para, j) => (
                  <p key={j}>{para}</p>
                ))}
                {e.onTopic && (
                  <p className="follow-up-basis">
                    {e.searched ? "From this guide and a web search." : "From this guide and the AI's own knowledge, without a web search."}
                  </p>
                )}
                {e.sources.length > 0 && (
                  <ul className="follow-up-sources">
                    {e.sources.map((s) => (
                      <li key={s.url}>
                        <a href={s.url} target="_blank" rel="noopener noreferrer">
                          {s.title} ↗
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </li>
          ))}
          {pending !== null && (
            <li>
              <p className="follow-up-q">
                <span className="visually-hidden">You asked: </span>
                {pending}
              </p>
              <div className="follow-up-a follow-up-busy" data-testid="follow-up-busy">
                <span className="mini-spinner" aria-hidden="true" />
                <span>{config.maxSearches > 0 ? "Searching and thinking…" : "Thinking…"}</span>
                <button type="button" className="link" onClick={cancel}>
                  <ArrowLeftIcon size={16} />
                  Cancel
                </button>
              </div>
            </li>
          )}
        </ol>
      )}

      {closed ? (
        <p className="follow-up-closed" data-testid="follow-up-closed">
          You've asked the most follow-up questions the included AI allows for this {quick ? "quick check" : "guide"}
          {config.perGuide > 0 ? ` (${config.perGuide})` : ""}. You can ask more with your own API key in AI settings.
        </p>
      ) : (
        <>
          {entries.length === 0 && pending === null && (
            <div className="chips follow-up-suggestions" role="group" aria-label="Suggested questions">
              {suggestedQuestions(report).map((s) => (
                <button key={s} type="button" className="chip" onClick={() => void ask(s)}>
                  {s}
                </button>
              ))}
            </div>
          )}
          <form className="follow-up-form" onSubmit={submit}>
            <label htmlFor={`${id}-q`} className="visually-hidden">
              Your question
            </label>
            <textarea
              id={`${id}-q`}
              ref={inputRef}
              rows={2}
              maxLength={max}
              value={question}
              placeholder={entries.length ? "Ask another question" : "Type your own question"}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={onKeyDown}
              disabled={pending !== null}
            />
            <div className="follow-up-actions">
              {question.length > max * 0.8 && (
                <span className="hint follow-up-count" aria-live="polite">
                  {question.length}/{max}
                </span>
              )}
              <button type="submit" disabled={!trimmed || pending !== null}>
                Ask
              </button>
            </div>
          </form>
        </>
      )}
      {/* Once closed, the note above says why; the proxy's refusal would only repeat it. */}
      {error && !closed && (
        <InlineAlert key={error.id} testId="follow-up-error">
          {error.message}
        </InlineAlert>
      )}
      {left !== null && left > 0 && (
        <p className="hint follow-up-left" data-testid="follow-up-left">
          {left} question{left === 1 ? "" : "s"} left for this {quick ? "quick check" : "guide"}.
        </p>
      )}
      <p className="disclaimer follow-up-note">
        AI answers can be wrong, so check anything that matters. Your questions stay in this browser tab: they aren't saved
        with the {quick ? "quick check" : "guide"} or shown to anyone you share it with.
      </p>
    </section>
  );
}
