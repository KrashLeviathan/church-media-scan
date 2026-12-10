import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { sampleReport } from "../lib/testFixtures";
import { ReportView } from "./ReportView";

afterEach(cleanup);

describe("ReportView", () => {
  it("renders the guide", () => {
    render(<ReportView report={sampleReport} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(sampleReport.media.title);
    expect(screen.getByText("Substitutionary atonement")).toBeTruthy();
    expect(screen.getByText("Common Sense Media ↗").getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("treats shared content as text, never HTML", () => {
    const evil = { ...sampleReport, media: { ...sampleReport.media, title: '<img src=x onerror="alert(1)">' } };
    const { container } = render(<ReportView report={evil} />);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe('<img src=x onerror="alert(1)">');
  });
});
