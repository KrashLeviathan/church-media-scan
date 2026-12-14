import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CatalogRecord } from "../lib/lookup";
import type { Identification } from "../lib/schema";
import { ConfirmStep } from "./ConfirmStep";

afterEach(cleanup);

const identification: Identification = {
  found: true,
  title: "The Hobbit",
  creator: "J.R.R. Tolkien",
  mediaType: "book",
  year: "1937",
  isbn: "",
  confidence: "high",
  notes: "Read from the cover.",
};

const record: CatalogRecord = {
  source: "openlibrary",
  title: "The Hobbit",
  authors: ["J.R.R. Tolkien"],
  year: 1937,
  isbn: null,
  description: null,
  subjects: [],
  pageCount: null,
  maturityRating: null,
  coverUrl: "https://covers.example/hobbit.jpg",
  infoUrl: null,
};

function renderStep(catalog: CatalogRecord[] | null, previewUrl: string | null) {
  return render(
    <ConfirmStep
      identification={identification}
      catalog={catalog}
      previewUrl={previewUrl}
      onAnalyze={() => {}}
      onStartOver={() => {}}
      error={null}
    />,
  );
}

describe("ConfirmStep", () => {
  it("shows no image when the photo won't load", () => {
    const { container } = renderStep([], "blob:http://localhost/gone");
    fireEvent.error(screen.getByAltText("Your photo"));
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".confirm-grid.no-cover")).not.toBeNull();
  });

  it("falls back from a broken cover to the photo", () => {
    renderStep([record], "blob:http://localhost/photo");
    fireEvent.error(screen.getByAltText("Cover of The Hobbit"));
    expect(screen.getByAltText("Your photo").getAttribute("src")).toBe("blob:http://localhost/photo");
  });
});
