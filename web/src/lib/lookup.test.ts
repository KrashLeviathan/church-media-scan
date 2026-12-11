import { describe, expect, it } from "vitest";
import { matchingRecords, normalizeTitle, type CatalogRecord } from "./lookup";

const rec = (title: string): CatalogRecord => ({
  source: "openlibrary",
  title,
  authors: [],
  year: null,
  isbn: null,
  description: null,
  subjects: [],
  pageCount: null,
  maturityRating: null,
  coverUrl: `https://covers.test/${encodeURIComponent(title)}.jpg`,
  infoUrl: null,
});

describe("normalizeTitle", () => {
  it("drops case, punctuation, subtitles, accents and a leading article", () => {
    expect(normalizeTitle("The Lion, the Witch & the Wardrobe: A Story")).toBe("lion the witch and the wardrobe");
    expect(normalizeTitle("Pokémon (Book 1)")).toBe("pokemon");
  });
});

describe("matchingRecords", () => {
  it("drops another book that a wrong ISBN brought in", () => {
    const records = [rec("Married by Morning"), rec("Dungeon Critters")];
    expect(matchingRecords(records, "Dungeon Critters").map((r) => r.title)).toEqual(["Dungeon Critters"]);
  });

  it("returns nothing when no record is the identified work", () => {
    expect(matchingRecords([rec("Married by Morning")], "Dungeon Critters")).toEqual([]);
  });

  it("keeps editions with a subtitle, article or series suffix", () => {
    const records = [rec("The Hobbit: Or There and Back Again"), rec("Hobbit"), rec("The Hobbit (Illustrated Edition)")];
    expect(matchingRecords(records, "The Hobbit")).toHaveLength(3);
    expect(matchingRecords([rec("Dungeon Critters Vol 1")], "Dungeon Critters")).toHaveLength(1);
  });

  it("does not match on a short shared word or a partial word", () => {
    expect(matchingRecords([rec("It Ends with Us")], "It")).toEqual([]);
    expect(matchingRecords([rec("Dungeon Crawler Carl")], "Dungeon")).toEqual([]);
  });
});
