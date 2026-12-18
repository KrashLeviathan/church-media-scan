import { describe, expect, it } from "vitest";
import { reportToText, SharePayload } from "./share";
import { sampleQuickReport, sampleReport } from "./testFixtures";

describe("plain-text guides", () => {
  it("formats a plain-text summary", () => {
    const text = reportToText(sampleReport, "https://example.app/r/AbCdEfGh_-123456");
    expect(text).toContain("The Lion, the Witch and the Wardrobe — C. S. Lewis (1950)");
    expect(text).toContain("Suggested age: 7+");
    expect(text).toContain("Full guide: https://example.app/r/AbCdEfGh_-123456");
    // The whole guide, not a summary: every detail, explanation and question.
    for (const c of sampleReport.contentAreas) expect(text).toContain(c.details);
    for (const p of [...sampleReport.worldview.positives, ...sampleReport.worldview.concerns]) {
      expect(text).toContain(p.explanation);
    }
    for (const q of sampleReport.discussionQuestions) expect(text).toContain(q);
    expect(text).toContain(sampleReport.media.summary);
    expect(text).toContain(sampleReport.worldview.overview);
    expect(text).toContain(sampleReport.audience.ageNote);
    // Categories go by their display labels.
    expect(text).toContain("🟢 Magic & spiritual themes: Mild");
    expect(text).not.toContain("Spiritual & occult content");
    expect(text).not.toMatch(/\n\n\n/);
  });
});

describe("thoroughness (the slider stop a guide was made at)", () => {
  it("travels with the guide and shows in the plain text", () => {
    const payload: SharePayload = { report: sampleReport, generatedAt: "2026-12-10T00:00:00.000Z", model: "m", level: 3 };
    expect(SharePayload.parse(payload)).toEqual(payload);
    expect(reportToText(sampleReport, undefined, { level: 3 })).toContain("Thoroughness: Standard Guide (3 of 4)");
    expect(reportToText(sampleQuickReport, undefined, { level: 1 })).toContain("Thoroughness: Quickest (1 of 4)");
    // Older guides have none, and say nothing about it.
    expect(reportToText(sampleReport)).not.toContain("Thoroughness");
  });

  it("refuses anything but a stop from 1 to 4", () => {
    const bad = { report: sampleReport, generatedAt: "2026-12-10T00:00:00.000Z", model: "m", level: 7 } as unknown as SharePayload;
    expect(() => SharePayload.parse(bad)).toThrow();
  });
});

describe("quick checks (fast mode)", () => {
  const quick: SharePayload = { report: sampleQuickReport, generatedAt: "2026-12-10T00:00:00.000Z", model: "gemini-3.5-flash-lite" };

  it("have the shape of a guide that can be saved and shared", () => {
    expect(SharePayload.parse(quick)).toEqual(quick);
  });

  it("says so when a guide has nothing worth discussing", () => {
    const report = { ...sampleReport, worldview: { ...sampleReport.worldview, concerns: [] } };
    expect(reportToText(report)).toContain("Worth discussing:\nNothing here stood out as a concern.");
  });

  it("copy as text: answers, levels and the fast-mode warning", () => {
    const text = reportToText(sampleQuickReport, "https://example.app/r/abc");
    expect(text).toContain("Quick check (less thorough than a full guide)");
    expect(text).toContain("✅ Same-sex relationships or gender identity themes? No");
    expect(text).toContain("🟠 Violence & gore: Moderate");
    expect(text).toContain("  Source: Plugged In");
    expect(text).toContain("Quick check: https://example.app/r/abc");
    expect(text).toContain("A quick check can miss things");
    expect(text).not.toContain("\n\n\n");
  });
});
