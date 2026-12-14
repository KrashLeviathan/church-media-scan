import { useEffect, useId, useState } from "react";
import { DEFAULT_REVIEW_PROMPT } from "../lib/prompts";
import { loadReviewPrompt, saveReviewPrompt } from "../lib/settings";
import { Header } from "./Header";
import { ArrowLeftIcon } from "./Icons";
import { usePageTitle } from "../lib/title";

/**
 * Unlinked page (/prompt) for editing the review prompt. Edits are saved in this
 * browser only and are never included in shared links.
 */
export function PromptPage() {
  usePageTitle("Prompt customization");
  const id = useId();
  const [prompt, setPrompt] = useState(loadReviewPrompt);
  const [saved, setSaved] = useState(true);

  // Save a couple of seconds after typing stops, and right away if the page is closed first.
  useEffect(() => {
    const save = () => {
      saveReviewPrompt(prompt);
      setSaved(true);
    };
    const timer = setTimeout(save, 2000);
    window.addEventListener("pagehide", save);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", save);
    };
  }, [prompt]);

  function change(value: string) {
    setPrompt(value);
    setSaved(false);
  }

  return (
    <div className="app">
      <Header />
      <main id="main" tabIndex={-1}>
        <section className="card prompt-page">
          <p className="eyebrow">Review prompt</p>
          <h1>Prompt customization</h1>
          <label htmlFor={`${id}-prompt`}>Instructions the AI follows when writing the review</label>
          <textarea
            id={`${id}-prompt`}
            className="prompt-editor"
            value={prompt}
            rows={22}
            spellCheck={false}
            onChange={(e) => change(e.target.value)}
          />
          <p className="hint">
            {saved ? "Saved on this device." : "Saving…"} The app always adds its fixed instructions after this (the
            content categories, evidence rules and safety rules), and the prompt is never included in shared links.
          </p>
          <div className="actions">
            <button
              type="button"
              className="secondary"
              onClick={() => change(DEFAULT_REVIEW_PROMPT)}
              disabled={prompt === DEFAULT_REVIEW_PROMPT}
            >
              Restore Default Prompt
            </button>
            <a className="button ghost" href="/">
              <ArrowLeftIcon size={18} />
              Back to scanning
            </a>
          </div>
        </section>
      </main>
    </div>
  );
}
