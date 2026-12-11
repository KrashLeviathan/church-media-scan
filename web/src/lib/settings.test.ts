import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_REVIEW_PROMPT, analysisSystem } from "./prompts";
import { loadReviewPrompt, saveReviewPrompt } from "./settings";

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
