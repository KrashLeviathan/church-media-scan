import { describe, expect, it } from "vitest";
import { researchUserText } from "./prompts";
import {
  DECISIONS_CAVEAT,
  DecisionAnswers,
  NO_SEARCH_CAVEAT,
  NOT_SEARCHED_CAVEAT,
  QUICK_NOT_SEARCHED_CAVEAT,
  applyEvidenceRules,
  applyQuickEvidenceRules,
  decisionsToQuickReport,
} from "./scan";
import { QuickReport, type ReportDraft } from "./schema";
import { sampleDecisionAnswers, sampleIdentification, sampleQuickDraft, sampleReport } from "./testFixtures";

const { sources: _sources, ...base } = sampleReport;
const draft = (areas: Partial<Record<string, { level: ReportDraft["contentAreas"][number]["level"]; evidence: string }>>): ReportDraft => ({
  ...base,
  contentAreas: base.contentAreas.map((a) => ({ ...a, ...(areas[a.category] ?? {}) })),
});
const research = { sources: [{ title: "pluggedin.com", url: "https://www.pluggedin.com/x" }] };
const area = (r: ReturnType<typeof applyEvidenceRules>, category: string) => r.contentAreas.find((a) => a.category === category)!;

describe("evidence rules", () => {
  it("keeps a sourced 'none' and lists the pages read", () => {
    const r = applyEvidenceRules(draft({}), research);
    expect(area(r, "Sexuality & gender identity").level).toBe("none");
    expect(r.confidence).toBe("high");
    expect(r.sources).toEqual(research.sources);
  });

  it("turns an unsourced 'none' into 'unknown' and caps confidence at medium", () => {
    const r = applyEvidenceRules(draft({ "Sexuality & gender identity": { level: "none", evidence: "own knowledge" } }), research);
    const s = area(r, "Sexuality & gender identity");
    expect(s.level).toBe("unknown");
    expect(s.details).toContain("No source the AI found confirmed");
    expect(r.confidence).toBe("medium");
    expect(r.caveats).toContain("Not confirmed by any source: Sexuality & gender identity.");
  });

  it("leaves non-sensitive categories alone", () => {
    const r = applyEvidenceRules(draft({ Consumerism: { level: "none", evidence: "" } }), research);
    expect(area(r, "Consumerism").level).toBe("none");
    expect(r.confidence).toBe("high");
  });

  it("without research: every sensitive 'none' is unverified and confidence is low", () => {
    const r = applyEvidenceRules(draft({}), null);
    expect(area(r, "Language").level).toBe("unknown");
    expect(area(r, "Consumerism").level).toBe("none");
    expect(r.confidence).toBe("low");
    expect(r.caveats.startsWith(NOT_SEARCHED_CAVEAT)).toBe(true);
    expect(applyEvidenceRules(draft({}), null, NO_SEARCH_CAVEAT).caveats).toContain("Web search wasn't available");
  });
});

describe("quick check evidence rules", () => {
  const search = { sources: [{ title: "pluggedin.com", url: "https://www.pluggedin.com/x" }] };

  it("keeps sourced answers, lists the pages read, and never claims high confidence", () => {
    const r = applyQuickEvidenceRules(sampleQuickDraft, search);
    expect(QuickReport.parse(r)).toEqual(r);
    expect(r.kind).toBe("quick");
    expect("found" in r).toBe(false);
    expect(r.questions.lgbtq.answer).toBe("no");
    expect(r.levels.sex.level).toBe("none");
    expect(r.confidence).toBe("medium");
    expect(r.sources).toEqual(search.sources);
    expect(r.caveats).toBe("");
  });

  it("turns an unsourced 'no' into 'unsure' and an unsourced 'none' into 'unknown'", () => {
    const r = applyQuickEvidenceRules(
      {
        ...sampleQuickDraft,
        questions: { ...sampleQuickDraft.questions, lgbtq: { answer: "no", note: "", source: "own knowledge" } },
        levels: { ...sampleQuickDraft.levels, language: { level: "none", note: "Clean.", source: "" } },
      },
      search,
    );
    expect(r.questions.lgbtq.answer).toBe("unsure");
    expect(r.questions.lgbtq.note).toContain("No source the AI found confirmed this");
    expect(r.levels.language.level).toBe("unknown");
    expect(r.levels.language.note).toContain("Clean.");
    expect(r.questions.lgbtq.source).toBe("");
    expect(r.caveats).toBe("Not confirmed by any source: Same-sex relationships or gender identity themes, Bad language.");
  });

  it("leaves 'yes' answers alone, sourced or not", () => {
    const r = applyQuickEvidenceRules(
      { ...sampleQuickDraft, questions: { ...sampleQuickDraft.questions, nudity: { answer: "yes", note: "Brief.", source: "" } } },
      null,
    );
    expect(r.questions.nudity.answer).toBe("yes");
  });

  it("without a search: every 'no' and 'none' is unverified and confidence is low", () => {
    const r = applyQuickEvidenceRules(sampleQuickDraft, null);
    expect(Object.values(r.questions).every((q) => q.answer === "unsure")).toBe(true);
    expect(r.levels.sex).toEqual({ level: "unknown", note: "No source the AI found confirmed this.", source: "" });
    expect(r.levels.violence.level).toBe("moderate");
    expect(r.confidence).toBe("low");
    expect(r.sources).toEqual([]);
    expect(r.caveats.startsWith(QUICK_NOT_SEARCHED_CAVEAT)).toBe(true);
  });
});

describe("quick check from Gemini's Decisions API", () => {
  const answers = DecisionAnswers.parse(sampleDecisionAnswers);
  const tweak = (over: Record<string, unknown>) => DecisionAnswers.parse({ ...sampleDecisionAnswers, ...over });

  it("turns likelihoods into answers, levels, an age and a bottom line, at low confidence", () => {
    const r = decisionsToQuickReport(sampleIdentification, answers);
    expect(QuickReport.parse(r)).toEqual(r);
    expect(r).toMatchObject({ kind: "quick", method: "decisions", confidence: "low", sources: [], officialRating: "" });
    expect(r.media).toEqual({ title: sampleIdentification.title, creator: "C. S. Lewis", mediaType: "book", year: "1950" });
    expect(r.questions.lgbtq).toEqual({ answer: "no", note: "Likelihood: 3%.", source: "" });
    expect(r.levels.violence).toEqual({ level: "moderate", note: "Most likely moderate (60%), but it could be mild (25%).", source: "" });
    expect(r.levels.sex.level).toBe("none");
    expect(r.levels.substances.level).toBe("mild");
    // The age covers at least 75% of the probability, so it errs older than the single likeliest answer.
    expect(r.suggestedMinimumAge).toBe(8);
    expect(r.faith).toBe("The AI rates its message as strongly in line with a Christian worldview (redemption, virtue, truth).");
    expect(r.bottomLine).toBe("Likely: moderate violence & gore. Suggested for ages 8+.");
    expect(r.caveats).toBe(DECISIONS_CAVEAT);
  });

  it("says 'No' and 'None' only when the model is confident, and 'Not sure' in between", () => {
    const r = decisionsToQuickReport(
      sampleIdentification,
      tweak({
        lgbtq: { type: "noul", noul: 0.2 },
        nudity: { type: "noul", noul: 0.6 },
        language: { type: "score", score: 0.3, probabilities: { "0": 0.7, "1": 0.3 } },
      }),
    );
    expect(r.questions.lgbtq.answer).toBe("unsure");
    expect(r.questions.nudity.answer).toBe("yes");
    expect(r.levels.language).toEqual({ level: "unknown", note: "Probably none (70%), but it could be mild (30%).", source: "" });
    expect(r.bottomLine).toBe("Likely: nudity and moderate violence & gore. Suggested for ages 8+.");
    expect(r.caveats).toBe(`${DECISIONS_CAVEAT} Not sure about: Same-sex relationships or gender identity themes, Bad language.`);
  });

  it("suggests adults only when the probability sits at the top, and says when nothing is flagged", () => {
    const adult = decisionsToQuickReport(sampleIdentification, tweak({ age: { type: "choice", choice: "age18", probabilities: { age17: 0.3, age18: 0.7 } } }));
    expect(adult.suggestedMinimumAge).toBe(18);
    expect(adult.bottomLine).toMatch(/Adults only\.$/);
    const calm = decisionsToQuickReport(sampleIdentification, tweak({ violence: { type: "score", score: 0, probabilities: { "0": 0.95, "1": 0.05 } } }));
    expect(calm.bottomLine).toBe("Nothing major flagged. Suggested for ages 8+.");
  });

  it("rejects answers that are missing or out of range", () => {
    expect(DecisionAnswers.safeParse({ ...sampleDecisionAnswers, nudity: undefined }).success).toBe(false);
    expect(DecisionAnswers.safeParse({ ...sampleDecisionAnswers, lgbtq: { type: "noul", noul: 1.5 } }).success).toBe(false);
  });
});

describe("research request", () => {
  it("asks for targeted searches and every season of a TV show", () => {
    const text = researchUserText({ ...sampleIdentification, title: "Severance", creator: "Dan Erickson", mediaType: "tv", year: "2022" }, null);
    expect(text).toContain("TV show (all seasons)");
    expect(text).toContain("IMDb Parents Guide (per season)");
    expect(text).toContain("LGBTQ characters");
    expect(text).toContain("suicide");
  });
});

describe("source list", async () => {
  const { cleanSources } = await import("./providers/types");
  it("drops non-https and repeats, and lists parent-review sites first", () => {
    const many = Array.from({ length: 14 }, (_, i) => ({ title: `site${i}.com`, url: `https://redirect.test/${i}` }));
    const out = cleanSources([
      ...many,
      { title: "site1.com", url: "https://redirect.test/again" },
      { title: "x", url: "javascript:alert(1)" },
      { title: "pluggedin.com", url: "https://redirect.test/pi" },
      { title: "Severance | IMDb Parents Guide", url: "https://www.imdb.com/title/tt11280740/parentalguide" },
    ]);
    expect(out).toHaveLength(12);
    expect(out.slice(0, 2).map((s) => s.title)).toEqual(["pluggedin.com", "Severance | IMDb Parents Guide"]);
    expect(out.filter((s) => s.title === "site1.com")).toHaveLength(1);
    expect(out.some((s) => s.url.startsWith("javascript"))).toBe(false);
  });
});
