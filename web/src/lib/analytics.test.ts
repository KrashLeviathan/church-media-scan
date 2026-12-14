import { describe, expect, it } from "vitest";
import { analyticsId, pageView, redactPath, track } from "./analytics";

describe("analytics", () => {
  it("takes guide keys, queries and fragments out of page addresses", () => {
    expect(redactPath("/r/AbCdEfGhIjKlMnOp")).toBe("/r/:guide");
    expect(redactPath("/r/AbCdEfGhIjKlMnOp/")).toBe("/r/:guide");
    expect(redactPath("/r#1.eJzLSM3JyQcABiwCFQ")).toBe("/r");
    expect(redactPath("/?settings")).toBe("/");
    expect(redactPath("/history")).toBe("/history");
    expect(redactPath("/")).toBe("/");
  });

  it("is off, and loads nothing, without a measurement ID", () => {
    expect(analyticsId).toBeNull();
    pageView("Scan");
    track("scan_step", { level: 4 });
    expect(window.gtag).toBeUndefined();
    expect(document.querySelector("script[src*='googletagmanager']")).toBeNull();
  });
});
