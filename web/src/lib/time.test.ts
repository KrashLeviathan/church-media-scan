import { afterEach, describe, expect, it, vi } from "vitest";
import { ago } from "./time";

describe("ago", () => {
  afterEach(() => vi.useRealTimers());

  it("measures from the current time by default", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-14T12:00:00Z"));
    expect(ago("2026-12-14T11:57:00Z")).toBe("3 minutes ago");
    expect(ago("2026-12-14T11:59:50Z")).toBe("just now");
    expect(ago("2026-12-13T12:00:00Z")).toBe("yesterday");
  });

  it("says never for a missing time", () => {
    expect(ago(null)).toBe("never");
  });

  it("uses the given now", () => {
    expect(ago("2026-12-14T10:00:00Z", Date.parse("2026-12-14T12:00:00Z"))).toBe("2 hours ago");
  });
});
