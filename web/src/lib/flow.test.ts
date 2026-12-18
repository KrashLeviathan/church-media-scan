import { describe, expect, it } from "vitest";
import { entryAt, isBusy, navEntry, pageFor, pagePath, readNavEntry, stepFor } from "./flow";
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

describe("stepFor", () => {
  const confirm = { name: "confirm" as const, identification: sampleIdentification, catalog: [], level: 4 as const };

  it("follows a background scan again after a reload or Forward", () => {
    const scan = { id: "abcdefghijklmnop", level: 4 as const, title: sampleIdentification.title };
    const entry = readNavEntry(structuredClone(navEntry("k1", confirm, null, true, scan)))!;
    expect(stepFor(entry, new Map())).toEqual({ name: "watching", scan });
    expect(isBusy({ name: "watching", scan })).toBe(true);
    // Its address is the page it started from, so a reload finds the entry.
    expect(entryAt(structuredClone(navEntry("k1", confirm, null, true, scan)), pagePath(confirm), new Map())).not.toBeNull();
  });

  it("shows the page a run started from when it ran in the browser", () => {
    expect(stepFor(navEntry("k1", confirm, null, true), new Map())).toEqual(confirm);
    expect(stepFor(navEntry("k1", confirm, null), new Map())).toEqual(confirm);
  });
});

describe("isBusy", () => {
  it("tells runs from pages", () => {
    expect(isBusy({ name: "checking", typed: true })).toBe(true);
    expect(isBusy({ name: "scan" })).toBe(false);
  });
});

describe("pagePath and entryAt", () => {
  const confirm = { name: "confirm" as const, identification: sampleIdentification, catalog: null, level: 4 as const };
  const report = { name: "report" as const, report: sampleReport, model: "m", generatedAt: "2026-12-14T00:00:00.000Z" };
  const ref = { id: "abcdefghijklmnop", createdAt: "2026-12-14T00:00:00.000Z", expiresAt: "2027-01-13T00:00:00.000Z" };

  it("gives each page its own address", () => {
    expect(pagePath({ name: "scan", query: "x" })).toBe("/");
    expect(pagePath(confirm)).toBe("/confirm");
    expect(pagePath({ ...report, save: { status: "saving" } })).toBe("/guide");
    expect(pagePath({ ...report, save: { status: "saved", ref } })).toBe("/r/abcdefghijklmnop");
  });

  it("shows an entry only at its own address, so / is always the scan page", () => {
    const entry = navEntry("k", confirm, null);
    expect(entryAt(entry, "/confirm", new Map())).toEqual(entry);
    expect(entryAt(entry, "/", new Map())).toBeNull();
    expect(entryAt(null, "/confirm", new Map())).toBeNull();
    // A run's entry is at the address of the page it started from.
    expect(entryAt(navEntry("k", { name: "scan" }, null, true), "/", new Map())).not.toBeNull();
  });

  it("keeps a guide that was still saving at a reload at its unsaved address", () => {
    const entry = navEntry("k", { ...report, save: { status: "saving" } }, null);
    expect(entryAt(entry, "/guide", new Map())).toEqual(entry);
  });
});
