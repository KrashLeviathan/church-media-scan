import type { Identification, QuickDraft, QuickReport, Report } from "./schema";

export const sampleIdentification: Identification = {
  found: true,
  title: "The Lion, the Witch and the Wardrobe",
  creator: "C. S. Lewis",
  mediaType: "book",
  year: "1950",
  isbn: "",
  confidence: "high",
  notes: "Title and author are printed on the cover.",
};

export const sampleReport: Report = {
  media: {
    title: "The Lion, the Witch and the Wardrobe",
    creator: "C. S. Lewis",
    mediaType: "book",
    year: "1950",
    summary: "Four siblings enter the land of Narnia through a wardrobe and join Aslan against the White Witch.",
  },
  audience: { officialRating: "Ages 8-12", suggestedMinimumAge: 7, ageNote: "A battle scene and Aslan's death may upset sensitive readers." },
  contentAreas: [
    { category: "Violence & scariness", level: "moderate", details: "A battle; Aslan is killed on the Stone Table.", evidence: "Plugged In; Common Sense Media" },
    { category: "Language", level: "none", details: "None.", evidence: "Plugged In; Common Sense Media" },
    { category: "Sex, romance & nudity", level: "none", details: "None.", evidence: "Plugged In; Common Sense Media" },
    { category: "Sexuality & gender identity", level: "none", details: "Nothing to note.", evidence: "Plugged In; Common Sense Media" },
    { category: "Drugs, alcohol & smoking", level: "mild", details: "Characters drink wine at a celebration.", evidence: "Plugged In; Common Sense Media" },
    { category: "Spiritual & occult content", level: "mild", details: "Fairy-tale magic in an imaginary world; the White Witch's sorcery is portrayed as evil and defeated.", evidence: "Plugged In; Common Sense Media" },
    { category: "Attitudes & behavior", level: "mild", details: "Edmund betrays his siblings, then repents.", evidence: "Plugged In; Common Sense Media" },
    { category: "Consumerism", level: "none", details: "None.", evidence: "Plugged In; Common Sense Media" },
  ],
  worldview: {
    overview: "An intentional allegory of the gospel: sin, substitutionary sacrifice, resurrection and restoration.",
    positives: [
      { theme: "Substitutionary atonement", explanation: "Aslan gives his life in Edmund's place.", scripture: "Romans 5:8" },
      { theme: "Repentance and forgiveness", explanation: "Edmund is fully restored after betraying his family.", scripture: "1 John 1:9" },
    ],
    concerns: [
      { theme: "A frightening sacrifice scene", explanation: "Aslan's death at the Stone Table may need talking through with young children.", scripture: "" },
    ],
  },
  discussionQuestions: ["Why did Aslan die for Edmund?", "How is Edmund's change like ours when we follow Jesus?"],
  bottomLine: "A classic that opens great conversations about the gospel. Read it together with younger children.",
  confidence: "high",
  caveats: "",
  sources: [{ title: "pluggedin.com", url: "https://www.pluggedin.com/book-reviews/the-lion-the-witch-and-the-wardrobe/" }],
};

/** The page the mock providers' research step "reads" (scripts/mock-ai.mjs), for the e2e tests to find in the guide. */
export const mockWebSource = { title: "Plugged In review", url: "https://www.pluggedin.com/book-reviews/mock/" };

/** What the AI answers to a follow-up question. */
export const sampleFollowUpAnswer = "Plugged In says the battle near the end is the most intense part, and it isn't gory.";

/** What the AI answers in fast mode for the same book. */
export const sampleQuickDraft: QuickDraft = {
  found: true,
  media: { title: "The Lion, the Witch and the Wardrobe", creator: "C. S. Lewis", mediaType: "book", year: "1950" },
  officialRating: "Ages 8-12",
  suggestedMinimumAge: 7,
  questions: {
    lgbtq: { answer: "no", note: "", source: "Plugged In" },
    nudity: { answer: "no", note: "", source: "Plugged In" },
    selfHarm: { answer: "no", note: "", source: "Common Sense Media" },
    mocksFaith: { answer: "no", note: "", source: "Plugged In" },
  },
  levels: {
    violence: { level: "moderate", note: "A battle; Aslan is killed on the Stone Table.", source: "Plugged In" },
    sex: { level: "none", note: "", source: "Plugged In" },
    language: { level: "none", note: "", source: "Common Sense Media" },
    substances: { level: "mild", note: "Wine at a celebration.", source: "Plugged In" },
    occult: { level: "mild", note: "The White Witch's magic is portrayed as evil.", source: "Plugged In" },
  },
  faith: "An intentional allegory of the gospel: sin, sacrifice, resurrection and restoration.",
  bottomLine: "A classic with a strong gospel picture. A battle and Aslan's death may upset sensitive readers.",
  confidence: "high",
  caveats: "",
};

const { found: _found, ...quickBase } = sampleQuickDraft;

/** The quick check the app makes from sampleQuickDraft after a search that read Plugged In. */
export const sampleQuickReport: QuickReport = {
  ...quickBase,
  kind: "quick",
  confidence: "medium",
  sources: [{ title: "pluggedin.com", url: "https://www.pluggedin.com/book-reviews/the-lion-the-witch-and-the-wardrobe/" }],
};

/** The answers Gemini's Decisions API might give for the same book (fast mode with Gemini). */
export const sampleDecisionAnswers = {
  lgbtq: { type: "noul", noul: 0.03, confidence: 0.97 },
  nudity: { type: "noul", noul: 0.04, confidence: 0.96 },
  selfHarm: { type: "noul", noul: 0.05, confidence: 0.95 },
  mocksFaith: { type: "noul", noul: 0.02, confidence: 0.98 },
  violence: { type: "score", score: 1.75, probabilities: { "0": 0.05, "1": 0.25, "2": 0.6, "3": 0.1 }, confidence: 0.6 },
  sex: { type: "score", score: 0.05, probabilities: { "0": 0.95, "1": 0.05, "2": 0, "3": 0 }, confidence: 0.95 },
  language: { type: "score", score: 0.07, probabilities: { "0": 0.93, "1": 0.07, "2": 0, "3": 0 }, confidence: 0.93 },
  substances: { type: "score", score: 0.75, probabilities: { "0": 0.3, "1": 0.65, "2": 0.05, "3": 0 }, confidence: 0.65 },
  occult: { type: "score", score: 1.2, probabilities: { "0": 0.1, "1": 0.6, "2": 0.3, "3": 0 }, confidence: 0.6 },
  age: { type: "choice", choice: "age08", probabilities: { age03: 0, age06: 0.3, age08: 0.5, age10: 0.2, age12: 0, age13: 0, age15: 0, age17: 0, age18: 0 }, confidence: 0.5 },
  faith: { type: "score", score: 3.6, probabilities: { "0": 0, "1": 0, "2": 0.05, "3": 0.3, "4": 0.65 }, confidence: 0.65 },
} as const;
