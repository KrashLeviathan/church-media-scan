import { describe, expect, it } from "vitest";
import { buildShareUrl, decodeShareFragment, encodeShareFragment, reportToText, SharePayload } from "./share";
import { sampleQuickReport, sampleReport } from "./testFixtures";

const payload: SharePayload = { report: sampleReport, generatedAt: "2026-12-10T00:00:00.000Z", model: "claude-opus-5-5" };

describe("share links", () => {
  it("round-trips a report through the URL fragment", async () => {
    const fragment = await encodeShareFragment(payload);
    expect(fragment).toMatch(/^1\.[\w-]+$/);
    expect(await decodeShareFragment(`#${fragment}`)).toEqual(payload);
  });

  it("keeps links reasonably short", async () => {
    const url = await buildShareUrl(payload, "https://example.app");
    expect(url.startsWith("https://example.app/r#1.")).toBe(true);
    expect(url.length).toBeLessThan(2500);
  });

  it("rejects malformed, tampered or unknown-version fragments", async () => {
    const good = await encodeShareFragment(payload);
    expect(await decodeShareFragment("")).toBeNull();
    expect(await decodeShareFragment("2." + good.slice(2))).toBeNull();
    expect(await decodeShareFragment("1.not*base64")).toBeNull();
    expect(await decodeShareFragment(good.slice(0, -10))).toBeNull();
  });

  it("rejects payloads that decode to the wrong shape", async () => {
    const bad = await encodeShareFragment(payload);
    // Re-encode an arbitrary object by abusing the encoder's internals via a valid but wrong payload.
    const wrong = { ...payload, report: { ...payload.report, confidence: "certain" } } as unknown as SharePayload;
    await expect(encodeShareFragment(wrong)).rejects.toThrow();
    expect(await decodeShareFragment(bad)).not.toBeNull();
  });

  it("rejects decompression bombs", async () => {
    const huge = new TextEncoder().encode(" ".repeat(5_000_000));
    const stream = new Response(huge).body!.pipeThrough(new CompressionStream("deflate-raw"));
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    let bin = "";
    bytes.forEach((b) => (bin += String.fromCharCode(b)));
    const b64 = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect(b64.length).toBeLessThan(60_000);
    expect(await decodeShareFragment(`1.${b64}`)).toBeNull();
  });

  it("formats a plain-text summary", () => {
    const text = reportToText(sampleReport, "https://example.app/r#1.abc");
    expect(text).toContain("The Lion, the Witch and the Wardrobe — C. S. Lewis (1950)");
    expect(text).toContain("Suggested age: 7+");
    expect(text).toContain("Full guide: https://example.app/r#1.abc");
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
  it("travels in share links and shows in the plain text", async () => {
    const payload: SharePayload = { report: sampleReport, generatedAt: "2026-12-10T00:00:00.000Z", model: "m", level: 3 };
    expect(await decodeShareFragment(await encodeShareFragment(payload))).toEqual(payload);
    expect(reportToText(sampleReport, undefined, { level: 3 })).toContain("Thoroughness: Standard Guide (3 of 4)");
    expect(reportToText(sampleQuickReport, undefined, { level: 1 })).toContain("Thoroughness: Quickest (1 of 4)");
    // Older guides have none, and say nothing about it.
    expect(reportToText(sampleReport)).not.toContain("Thoroughness");
  });

  it("refuses anything but a stop from 1 to 4", async () => {
    const bad = { report: sampleReport, generatedAt: "2026-12-10T00:00:00.000Z", model: "m", level: 7 } as unknown as SharePayload;
    expect(() => SharePayload.parse(bad)).toThrow();
  });
});

describe("quick checks (fast mode)", () => {
  const quick: SharePayload = { report: sampleQuickReport, generatedAt: "2026-12-10T00:00:00.000Z", model: "gemini-3.5-flash-lite" };

  it("round-trip through a share link like a full guide", async () => {
    expect(await decodeShareFragment(`#${await encodeShareFragment(quick)}`)).toEqual(quick);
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
