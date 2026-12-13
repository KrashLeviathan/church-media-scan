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
    { category: "Sexuality & gender identity", level: "none", details: "None.", evidence: "Plugged In; Common Sense Media" },
    { category: "Drugs, alcohol & smoking", level: "mild", details: "Characters drink wine at a celebration.", evidence: "Plugged In; Common Sense Media" },
    { category: "Spiritual & occult content", level: "mild", details: "The White Witch uses magic; it is portrayed as evil.", evidence: "Plugged In; Common Sense Media" },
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
      { theme: "Magic", explanation: "Magic appears, but evil sorcery is clearly condemned.", scripture: "Deuteronomy 18:10-12" },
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
