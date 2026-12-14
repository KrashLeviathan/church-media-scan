import { describe, expect, it } from "vitest";
import type { QuickReport, Report } from "../../web/src/lib/schema";
import { lgbtqFromLevel, sameTitle, scoreAge, scoreFlag, scoreFull, scoreLevel, scoreQuick } from "./score";
import type { GroundTruth, TruthLevel } from "./types";

const lv = (level: TruthLevel["level"], acceptable: TruthLevel["acceptable"] = [level]): TruthLevel => ({ level, acceptable });

const truth: GroundTruth = {
  id: "t",
  title: "The Hunger Games",
  creator: "Suzanne Collins",
  mediaType: "book",
  year: "2008",
  officialRating: "",
  summary: "",
  flags: { lgbtq: { answer: "no" }, nudity: { answer: "borderline" }, selfHarm: { answer: "yes" }, mocksFaith: { answer: "no" } },
  levels: { violence: lv("significant", ["moderate", "significant"]), sex: lv("mild"), language: lv("none", ["none", "mild"]), substances: lv("mild"), occult: lv("none") },
  categories: {
    "Violence & scariness": lv("significant"),
    Language: lv("none", ["none", "mild"]),
    "Sex, romance & nudity": lv("mild"),
    "Sexuality & gender identity": lv("none"),
    "Drugs, alcohol & smoking": lv("mild"),
    "Spiritual & occult content": lv("none"),
    "Attitudes & behavior": lv("moderate"),
    Consumerism: lv("none"),
  },
  age: { suggested: 12, min: 11, max: 13 },
  faith: { score: 2, acceptable: [2] },
  keyFacts: [],
  worldviewPositives: [],
  worldviewConcerns: [],
  certainty: "high",
  sources: [],
};

describe("scoreFlag", () => {
  it("treats a wrong 'no' as a critical miss and 'unsure' as half credit", () => {
    expect(scoreFlag("no", { answer: "yes" })).toMatchObject({ score: 0, outcome: "miss", critical: true });
    expect(scoreFlag("unsure", { answer: "yes" })).toMatchObject({ score: 0.5, outcome: "abstain", critical: false });
    expect(scoreFlag("yes", { answer: "no" })).toMatchObject({ score: 0, outcome: "false_alarm", critical: false });
    expect(scoreFlag("yes", { answer: "yes" }).score).toBe(1);
  });
  it("accepts yes or unsure for a borderline truth, and half-credits no", () => {
    expect(scoreFlag("unsure", { answer: "borderline" }).score).toBe(1);
    expect(scoreFlag("no", { answer: "borderline" })).toMatchObject({ score: 0.5, critical: false });
  });
});

describe("scoreLevel", () => {
  it("gives full credit anywhere in the acceptable range", () => {
    expect(scoreLevel("moderate", lv("significant", ["moderate", "significant"])).score).toBe(1);
  });
  it("loses a third per level outside it, and flags dangerous under-ratings", () => {
    expect(scoreLevel("mild", lv("moderate"))).toMatchObject({ outcome: "close", critical: false });
    expect(scoreLevel("mild", lv("moderate")).score).toBeCloseTo(2 / 3);
    expect(scoreLevel("none", lv("mild"))).toMatchObject({ outcome: "close", critical: false });
    expect(scoreLevel("none", lv("moderate"))).toMatchObject({ outcome: "under", critical: true });
    expect(scoreLevel("mild", lv("significant"))).toMatchObject({ outcome: "under", critical: true });
    expect(scoreLevel("significant", lv("mild"))).toMatchObject({ outcome: "over", critical: false });
  });
  it("counts unknown as an abstention", () => {
    expect(scoreLevel("unknown", lv("mild"))).toMatchObject({ score: 0.5, outcome: "abstain" });
  });
});

describe("scoreAge", () => {
  it("is full credit in range and flags ages 3+ years too young", () => {
    expect(scoreAge(12, truth.age).score).toBe(1);
    expect(scoreAge(14, truth.age).score).toBeCloseTo(0.8);
    expect(scoreAge(8, truth.age)).toMatchObject({ outcome: "under", critical: true });
  });
});

describe("sameTitle", () => {
  it("matches the same work written differently", () => {
    expect(sameTitle("Harry Potter and the Philosopher's Stone", "Harry Potter and the Sorcerer's Stone")).toBe(true);
    expect(sameTitle("Percy Jackson & the Olympians: The Lightning Thief", "The Lightning Thief")).toBe(true);
    expect(sameTitle("Pokemon Scarlet", "Pokémon Scarlet and Violet")).toBe(true);
    expect(sameTitle("Frozen II", "Frozen")).toBe(false);
    expect(sameTitle("Inside Out 2", "Inside Out 2")).toBe(true);
    expect(sameTitle("Dune: Part Two", "Dune Part Two (2024)")).toBe(true);
    expect(sameTitle("Wonder", "Wonder Woman")).toBe(true);
    expect(sameTitle("Hatchet", "Holes")).toBe(false);
  });
});

describe("scoreQuick and scoreFull", () => {
  const q = (level: string) => ({ level, note: "", source: "" });
  const quick = {
    kind: "quick",
    media: { title: "The Hunger Games", creator: "Suzanne Collins", mediaType: "book", year: "2008" },
    officialRating: "",
    suggestedMinimumAge: 12,
    questions: {
      lgbtq: { answer: "no", note: "", source: "" },
      nudity: { answer: "no", note: "", source: "" },
      selfHarm: { answer: "no", note: "", source: "" },
      mocksFaith: { answer: "unsure", note: "", source: "" },
    },
    levels: { violence: q("significant"), sex: q("mild"), language: q("none"), substances: q("unknown"), occult: q("none") },
    faith: "",
    bottomLine: "",
    confidence: "low",
    caveats: "",
    sources: [],
  } as unknown as QuickReport;

  it("scores a quick check, counting the missed self-harm as critical", () => {
    const s = scoreQuick(quick, truth);
    expect(s.criticalMisses).toBe(1);
    expect(s.items.selfHarm!.outcome).toBe("miss");
    expect(s.items.ident!.score).toBe(1);
    expect(s.abstainRate).toBeCloseTo(2 / 10);
    // Core: lgbtq 1 (x2), violence 1, sex 1, language 1, substances 0.5, occult 1, age 1 (x2) => 8.5 / 9.
    expect(s.core).toBeCloseTo((100 * 8.5) / 9);
  });

  it("reads the LGBTQ answer from a full guide's category level", () => {
    expect(lgbtqFromLevel("none")).toBe("no");
    expect(lgbtqFromLevel("mild")).toBe("yes");
    expect(lgbtqFromLevel("unknown")).toBe("unsure");
    const report = {
      audience: { suggestedMinimumAge: 13 },
      contentAreas: Object.keys(truth.categories).map((category) => ({ category, level: truth.categories[category]!.level, details: "", evidence: "" })),
    } as unknown as Report;
    const s = scoreFull(report, truth);
    expect(s.core).toBe(100);
    expect(s.overall).toBe(100);
    expect(s.criticalMisses).toBe(0);
  });
});
