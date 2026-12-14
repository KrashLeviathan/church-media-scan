import { describe, expect, it } from "vitest";
import { isBusy, navEntry, pageFor, readNavEntry } from "./flow";
import { sampleIdentification, sampleReport } from "./testFixtures";

describe("readNavEntry", () => {
  it("reads the flow's own entries, structured-cloned as history.state is", () => {
    const entry = navEntry("k1", { name: "confirm", identification: sampleIdentification, catalog: null, level: 4 }, null);
    expect(readNavEntry(structuredClone(entry))).toEqual(entry);
  });

  it("ignores anything else", () => {
    expect(readNavEntry(null)).toBeNull();
    expect(readNavEntry("x")).toBeNull();
    expect(readNavEntry({ key: "k", page: { name: "scan" } })).toBeNull();
    expect(readNavEntry({ flow: "scan", key: "k", page: { name: "analyzing" } })).toBeNull();
  });

  it("marks a run's entry, which holds the page it started from", () => {
    const entry = navEntry("k2", { name: "scan" }, "blob:x", true);
    expect(entry.busy).toBe(true);
    expect(readNavEntry(entry)?.page).toEqual({ name: "scan" });
  });
});

describe("pageFor", () => {
  const report = { name: "report" as const, report: sampleReport, model: "m", generatedAt: "2026-12-14T00:00:00.000Z" };

  it("shows how a save ended once the page was left", () => {
    const ref = { id: "abc", createdAt: "2026-12-14T00:00:00.000Z", expiresAt: "2027-01-13T00:00:00.000Z" };
    const entry = navEntry("k", { ...report, save: { status: "saving" } }, null);
    const known = new Map([[report.generatedAt, { status: "saved" as const, ref }]]);
    expect(pageFor(entry, known)).toEqual({ ...report, save: { status: "saved", ref } });
  });

  it("doesn't wait for a save from before a reload", () => {
    const page = pageFor(navEntry("k", { ...report, save: { status: "saving" } }, null), new Map());
    expect(page.name === "report" && page.save.status).toBe("failed");
  });

  it("leaves other pages as they are", () => {
    expect(pageFor(navEntry("k", { name: "scan" }, null), new Map())).toEqual({ name: "scan" });
  });
});

describe("isBusy", () => {
  it("tells runs from pages", () => {
    expect(isBusy({ name: "checking", typed: true })).toBe(true);
    expect(isBusy({ name: "scan" })).toBe(false);
  });
});
