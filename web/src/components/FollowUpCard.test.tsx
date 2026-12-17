import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiRun } from "../lib/ai";
import { followUpGuideKey, loadFollowUps, suggestedQuestions } from "../lib/followups";
import { byoRouting } from "../lib/routing";
import { sampleQuickReport, sampleReport } from "../lib/testFixtures";
import { ReportView } from "./ReportView";

afterEach(cleanup);
beforeEach(() => window.sessionStorage.clear());

const config = { perGuide: 10, maxSearches: 2, maxQuestionChars: 500 };
const generatedAt = "2026-12-12T10:00:00.000Z";

/** A fake Gemini answering every question with `answer` (or failing with `status`). */
function run(answer: unknown, status = 200): { start: () => AiRun; bodies: string[] } {
  const bodies: string[] = [];
  const fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(String(init?.body));
    if (status !== 200) return new Response("{}", { status });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] }), { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  return {
    bodies,
    start: () => ({ settings: { provider: "gemini", apiKey: "k", routing: byoRouting("gemini", "a", "b"), fetch }, client: null, via: "own" }),
  };
}

describe("follow-up questions", () => {
  it("show only when the page passes them in, between Talk about it and Check other reviews", () => {
    const { rerender } = render(<ReportView report={sampleReport} generatedAt={generatedAt} />);
    expect(screen.queryByTestId("follow-ups")).toBeNull();
    rerender(<ReportView report={sampleReport} generatedAt={generatedAt} followUps={{ config, start: run({}).start, signedIn: false }} />);
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings.indexOf("Ask a follow-up")).toBe(headings.indexOf("Talk about it") + 1);
    expect(headings.indexOf("Check other reviews")).toBe(headings.indexOf("Ask a follow-up") + 1);
  });

  it("appear on a quick check too, before Check other reviews", () => {
    render(<ReportView report={sampleQuickReport} generatedAt={generatedAt} followUps={{ config, start: run({}).start, signedIn: false }} />);
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings.indexOf("Check other reviews")).toBe(headings.indexOf("Ask a follow-up") + 1);
    expect(screen.getByText("Why this suggested age?")).toBeTruthy();
  });

  it("ask the AI, show its answer as text, and keep the thread for this tab", async () => {
    const ai = run({ onTopic: true, answer: '<b>Mostly</b> mild.\n\nOne scary scene.' });
    render(<ReportView report={sampleReport} generatedAt={generatedAt} followUps={{ config, start: ai.start, signedIn: false }} />);
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "  Is it scary?  " } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    const answer = await screen.findByTestId("follow-up-answer");
    expect(answer.textContent).toContain("<b>Mostly</b> mild.");
    expect(answer.querySelector("b")).toBeNull();
    expect(answer.querySelectorAll("p").length).toBe(3); // two paragraphs and where it came from
    expect(screen.getByText("Is it scary?")).toBeTruthy();
    // The guide and the question went to the AI; the question box is empty again.
    expect(ai.bodies[0]).toContain(sampleReport.media.title);
    expect(ai.bodies[0]).toContain("The parent's question: Is it scary?");
    expect((screen.getByLabelText("Your question") as HTMLTextAreaElement).value).toBe("");
    expect(loadFollowUps(followUpGuideKey(sampleReport, generatedAt))).toHaveLength(1);

    // A second question carries the first as context.
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "And for a 7-year-old?" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    await waitFor(() => expect(screen.getAllByTestId("follow-up-answer")).toHaveLength(2));
    expect(ai.bodies[1]).toContain("<earlier_questions>");
    expect(ai.bodies[1]).toContain("Parent: Is it scary?");

    // Opened again (a reload, or Back), the thread is still there.
    cleanup();
    render(<ReportView report={sampleReport} generatedAt={generatedAt} followUps={{ config, start: ai.start, signedIn: false }} />);
    expect(screen.getAllByTestId("follow-up-answer")).toHaveLength(2);
  });

  it("asks a suggested question with one tap", async () => {
    const ai = run({ onTopic: true, answer: "The battle." });
    render(<ReportView report={sampleReport} generatedAt={generatedAt} followUps={{ config, start: ai.start, signedIn: false }} />);
    const first = suggestedQuestions(sampleReport)[0]!;
    fireEvent.click(screen.getByRole("button", { name: first }));
    await screen.findByTestId("follow-up-answer");
    expect(ai.bodies[0]).toContain(`The parent's question: ${first}`);
    // Suggestions are only for starting out.
    expect(screen.queryByRole("button", { name: first })).toBeNull();
  });

  it("puts the question back and explains when it fails", async () => {
    const ai = run({}, 429);
    render(<ReportView report={sampleReport} generatedAt={generatedAt} followUps={{ config, start: ai.start, signedIn: false }} />);
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "Is it scary?" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    expect((await screen.findByTestId("follow-up-error")).textContent).toMatch(/rate limit/);
    expect((screen.getByLabelText("Your question") as HTMLTextAreaElement).value).toBe("Is it scary?");
  });

  it("keep questions to the admin's length and say when the AI found nothing on topic", async () => {
    const ai = run({ onTopic: false, answer: "I can help with questions about this book." });
    render(<ReportView report={sampleReport} generatedAt={generatedAt} followUps={{ config: { ...config, maxQuestionChars: 60 }, start: ai.start, signedIn: false }} />);
    const box = screen.getByLabelText("Your question") as HTMLTextAreaElement;
    expect(box.maxLength).toBe(60);
    fireEvent.change(box, { target: { value: "What's the weather tomorrow?" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    const answer = await screen.findByTestId("follow-up-answer");
    expect(answer.className).toContain("off-topic");
    expect(answer.textContent).not.toContain("web search");
  });
});
