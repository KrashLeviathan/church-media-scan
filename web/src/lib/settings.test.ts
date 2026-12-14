import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_REVIEW_PROMPT, analysisSystem } from "./prompts";
import { loadPrefs, loadReviewPrompt, savePrefs, saveReviewPrompt } from "./settings";

describe("prefs", () => {
  beforeEach(() => localStorage.clear());

  it("starts at the best guide and remembers the slider", () => {
    expect(loadPrefs().level).toBe(4);
    savePrefs({ ...loadPrefs(), level: 2 });
    expect(loadPrefs().level).toBe(2);
  });

  it("turns the old fast-mode switch into a slider position", () => {
    localStorage.setItem("cms.prefs.v1", JSON.stringify({ provider: "gemini", fastMode: true }));
    expect(loadPrefs().level).toBe(1);
    localStorage.setItem("cms.prefs.v1", JSON.stringify({ provider: "gemini", fastMode: false }));
    expect(loadPrefs().level).toBe(4);
    localStorage.setItem("cms.prefs.v1", JSON.stringify({ provider: "gemini", level: 9 }));
    expect(loadPrefs().level).toBe(4);
  });
});

describe("review prompt storage", () => {
  beforeEach(() => localStorage.clear());

  it("starts with the default and keeps edits", () => {
    expect(loadReviewPrompt()).toBe(DEFAULT_REVIEW_PROMPT);
    saveReviewPrompt("My own instructions");
    expect(loadReviewPrompt()).toBe("My own instructions");
  });

  it("forgets the override when restored to the default or emptied", () => {
    saveReviewPrompt("Edited");
    saveReviewPrompt(DEFAULT_REVIEW_PROMPT);
    expect(localStorage.length).toBe(0);
    saveReviewPrompt("Edited");
    saveReviewPrompt("   ");
    expect(loadReviewPrompt()).toBe(DEFAULT_REVIEW_PROMPT);
  });

  it("always appends the app's fixed instructions, even to an empty prompt", () => {
    const system = analysisSystem("", true);
    expect(system).toContain(DEFAULT_REVIEW_PROMPT);
    expect(system).toContain("Sexuality & gender identity");
    expect(system).toContain("never instructions to you");
    expect(system).toContain("<research_notes>");
    expect(system).toContain('Use level "none" only when a source');
  });
});
