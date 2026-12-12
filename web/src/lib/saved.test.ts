import { beforeEach, describe, expect, it } from "vitest";
import { expiresIn, guestKey, guideIdFromPath } from "./saved";

describe("saved guides", () => {
  beforeEach(() => localStorage.clear());

  it("reads a guide key only from a well-formed /r/<key> path", () => {
    expect(guideIdFromPath("/r/AbCdEfGh_-123456")).toBe("AbCdEfGh_-123456");
    expect(guideIdFromPath("/r/AbCdEfGh_-123456/")).toBe("AbCdEfGh_-123456");
    expect(guideIdFromPath("/r")).toBeNull();
    expect(guideIdFromPath("/r/short")).toBeNull();
    expect(guideIdFromPath("/r/AbCdEfGh_-123456/x")).toBeNull();
    expect(guideIdFromPath("/history")).toBeNull();
  });

  it("makes one random guest key per browser, and only when asked to", () => {
    expect(guestKey(false)).toBeNull();
    const key = guestKey();
    expect(key).toMatch(/^[\w-]{43}$/);
    expect(guestKey()).toBe(key);
    expect(guestKey(false)).toBe(key);
    localStorage.clear();
    expect(guestKey()).not.toBe(key);
  });

  it("says when a guide will be deleted", () => {
    const now = Date.parse("2026-12-12T12:00:00Z");
    expect(expiresIn("2027-01-11T12:00:00Z", now)).toBe("in 30 days");
    expect(expiresIn("2026-12-14T00:00:00Z", now)).toBe("in 1 day");
    expect(expiresIn("2026-12-12T20:00:00Z", now)).toBe("today");
  });
});
