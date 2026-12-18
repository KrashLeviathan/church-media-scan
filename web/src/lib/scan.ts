import { z } from "zod";
import {
  analysisSystem,
  analysisUserText,
  DECISION_AGES,
  decisionInput,
  followUpSystem,
  followUpUserText,
  decisionQuestions,
  FAITH_LEVELS,
  identifyUserText,
  IDENTIFY_SYSTEM,
  MAX_QUICK_SEARCHES,
  MAX_RESEARCH_SEARCHES,
  QUICK_SYSTEM,
  quickUserText,
  quickUserTextFor,
  RESEARCH_SYSTEM,
  researchUserText,
} from "./prompts";
import { PROVIDERS, ProviderError, type AiImage, type CallOptions, type GroundedResult, type ProviderId, type ResearchResult } from "./providers";
import {
  CONTENT_CATEGORIES,
  categoryLabel,
  FollowUpDraft,
  Identification,
  QUICK_LEVELS,
  QUICK_QUESTIONS,
  QuickDraft,
  ReportDraft,
  toPortableJsonSchema,
  type AnyReport,
  type QuickReport,
  type Report,
  type Source,
} from "./schema";
import { reportToText } from "./share";
import type { CatalogRecord } from "./lookup";
import { chainFor, taggedFetch, withFallback, type ChainLink, type Routing, type TaskId } from "./routing";

export interface AiSettings {
  provider: ProviderId;
  /** The model, and fallbacks, for each part of each scan level (see routing.ts). */
  routing: Routing;
  apiKey: string;
  /** Overrides fetch for every provider request (used by the included-AI mode). */
  fetch?: typeof fetch;
  /** Included AI: tag each request with its task, for the admin's model-health report. */
  tagRequests?: boolean;
  /** Included AI: false for its own refusals (the daily limit, ...), which another model wouldn't get past. */
  canFallBack?: (error: unknown) => boolean;
}

/** A finished step's result and the model that produced it. */
export interface Produced<T> {
  value: T;
  model: string;
}

const identificationJson = toPortableJsonSchema(Identification);
const reportJson = toPortableJsonSchema(ReportDraft);
const quickJson = toPortableJsonSchema(QuickDraft);
const followUpJson = toPortableJsonSchema(FollowUpDraft);

function validate<T>(schema: z.ZodType<T>, value: unknown, provider: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ProviderError(`${provider} returned an answer in an unexpected shape. Try again.`, "bad_output");
  return parsed.data;
}

/** Options for one request: the chain link's model, and in included-AI mode, its task tags. */
function callOpts(s: AiSettings, task: TaskId, link: ChainLink, priorFailure: string | undefined, signal?: AbortSignal, guide?: string): CallOptions {
  const f = s.fetch && s.tagRequests ? taggedFetch(s.fetch, { task, attempt: link.attempt, priorFailure, guide }) : s.fetch;
  return { apiKey: s.apiKey, model: link.model, signal, fetch: f };
}

/** Runs one step of a task with each of its models in turn (see withFallback). */
function runTask<T>(
  settings: AiSettings,
  task: TaskId,
  run: (opts: CallOptions, link: ChainLink) => Promise<T>,
  signal?: AbortSignal,
  chain: ChainLink[] = chainFor(settings.routing, task),
): Promise<Produced<T>> {
  return withFallback(chain, (link, prior) => run(callOpts(settings, task, link, prior, signal), link), settings.canFallBack);
}

/** Which identify task each level uses. */
export type IdentifyTask = "quick1.identify" | "quick2.identify" | "full3.identify" | "full4.identify";

export async function identifyMedia(
  settings: AiSettings,
  task: IdentifyTask,
  input: { image?: AiImage; typedQuery?: string },
  signal?: AbortSignal,
): Promise<Identification> {
  const provider = PROVIDERS[settings.provider];
  const { value } = await runTask(
    settings,
    task,
    async (opts) => {
      const raw = await provider.generate(
        {
          system: IDENTIFY_SYSTEM,
          // Reading a cover needs little reasoning; this keeps the first step quick.
          effort: "low",
          userText: identifyUserText(input.typedQuery ?? null),
          image: input.image,
          schemaName: "identification",
          jsonSchema: identificationJson,
        },
        opts,
      );
      // Inside the attempt, so an answer in the wrong shape tries the next model.
      return validate(Identification, raw, provider.label);
    },
    signal,
  );
  return value;
}

export function summarizeCatalog(records: CatalogRecord[]): string | null {
  if (records.length === 0) return null;
  return records
    .slice(0, 3)
    .map((r) =>
      [
        `- ${r.title}${r.authors.length ? ` by ${r.authors.join(", ")}` : ""}${r.year ? ` (${r.year})` : ""} [${r.source}]`,
        r.maturityRating && `  Publisher maturity flag: ${r.maturityRating}`,
        r.subjects.length > 0 && `  Subjects: ${r.subjects.join(", ")}`,
        r.description && `  Description: ${r.description}`,
      ]
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n");
}

export const NO_SEARCH_CAVEAT =
  "Web search wasn't available with this API key (the provider refused it with a quota error), so this guide is based on the AI's own knowledge only and may miss details. Preview the work yourself before deciding.";

export const NOT_SEARCHED_CAVEAT =
  "The AI didn't find any web sources for this title, so this guide is based on its own knowledge only and may miss details. Preview the work yourself before deciding.";

/** Categories where a wrong "none" would mislead a parent most; these need a source to be rated "none". */
const NEEDS_EVIDENCE = new Set<string>(CONTENT_CATEGORIES.filter((c) => c !== "Attitudes & behavior" && c !== "Consumerism"));

function unsupported(evidence: string): boolean {
  return !evidence.trim() || /own knowledge|none found|^n\/?a$/i.test(evidence.trim());
}

/**
 * The rules the app enforces on the AI's draft, whatever the model says:
 * - "none" in a sensitive category needs a named source from real research, else it becomes "unknown";
 * - confidence is "low" without research, and at most "medium" while a sensitive category is unverified;
 * - the guide lists the web pages the research step actually read.
 */
export function applyEvidenceRules(
  draft: ReportDraft,
  research: Pick<ResearchResult, "sources"> | null,
  noResearchCaveat = NOT_SEARCHED_CAVEAT,
): Report {
  const contentAreas = draft.contentAreas.map((area) => {
    if (!NEEDS_EVIDENCE.has(area.category) || area.level !== "none") return area;
    if (research && !unsupported(area.evidence)) return area;
    return {
      ...area,
      level: "unknown" as const,
      details: `No source the AI found confirmed that this is absent, so treat it as unchecked. The AI's own impression: ${area.details}`,
    };
  });
  const unverified = contentAreas
    .filter((a) => NEEDS_EVIDENCE.has(a.category) && (a.level === "unknown" || unsupported(a.evidence)))
    .map((a) => categoryLabel(a.category));

  let confidence = draft.confidence;
  const caveats = [draft.caveats];
  if (!research) {
    confidence = "low";
    caveats.unshift(noResearchCaveat);
  } else if (unverified.length > 0) {
    if (confidence === "high") confidence = "medium";
    caveats.push(`Not confirmed by any source: ${unverified.join(", ")}.`);
  }
  return {
    ...draft,
    contentAreas,
    confidence,
    caveats: caveats.filter(Boolean).join(" "),
    sources: research?.sources ?? [],
  };
}

/** Which review task each full-guide level uses. */
export type ReviewTask = "full3.review" | "full4.review";

/** The parts of a full guide, in order: web research, then writing the guide from its notes. */
export type GuideStep = "research" | "write";

export async function analyzeMedia(
  settings: AiSettings,
  task: ReviewTask,
  identification: Identification,
  catalog: CatalogRecord[],
  reviewPrompt: string,
  signal?: AbortSignal,
  /** Called as each part starts (background scans report it as their progress). */
  onStep?: (step: GuideStep) => void | Promise<void>,
): Promise<Produced<Report>> {
  const provider = PROVIDERS[settings.provider];
  const catalogSummary = summarizeCatalog(catalog);
  let chain = chainFor(settings.routing, task);

  // Step 1: targeted web research, as its own request so the model has to search before it judges.
  let research: ResearchResult | null = null;
  let noResearchCaveat = NOT_SEARCHED_CAVEAT;
  await onStep?.("research");
  try {
    const done = await runTask(
      settings,
      task,
      (opts) =>
        provider.research(
          {
            system: RESEARCH_SYSTEM,
            userText: researchUserText(identification, catalogSummary),
            // Choosing searches and judging sources is where accuracy is won, so this step keeps medium effort.
            effort: "medium",
            maxSearches: MAX_RESEARCH_SEARCHES,
          },
          opts,
        ),
      signal,
      chain,
    );
    research = done.value;
    // Write with the model that researched: any before it in the chain just failed.
    chain = chain.slice(chain.findIndex((l) => l.model === done.model));
    // Notes written without a single search are only the model's memory; don't present them as research.
    if (research.queries.length === 0 && research.sources.length === 0) research = null;
  } catch (error) {
    // Some keys (e.g. a Gemini project without search quota) refuse only the search tool, with a 429.
    // Carry on without research rather than leave the parent with nothing, and say so in the guide.
    if (!(error instanceof ProviderError) || error.kind !== "rate_limit") throw error;
    noResearchCaveat = NO_SEARCH_CAVEAT;
  }

  // Step 2: write the guide from the notes.
  await onStep?.("write");
  const { value, model } = await runTask(
    settings,
    task,
    async (opts) => {
      const raw = await provider.generate(
        {
          system: analysisSystem(reviewPrompt, research !== null),
          // The facts are already in the notes; writing them up doesn't need long deliberation.
          // Without research the model works from memory, so let it think harder.
          effort: research ? "low" : "medium",
          userText: analysisUserText(identification, catalogSummary, research?.notes ?? null),
          schemaName: "parent_media_guide",
          jsonSchema: reportJson,
        },
        opts,
      );
      return validate(ReportDraft, raw, provider.label);
    },
    signal,
    chain,
  );
  return { value: applyEvidenceRules(value, research, noResearchCaveat), model };
}

export const QUICK_NO_SEARCH_CAVEAT =
  "The AI couldn't search the web for this quick check (the provider refused it), so the answers come from its own knowledge only and may miss details.";

export const QUICK_NOT_SEARCHED_CAVEAT =
  "The AI didn't find any web sources for this title, so the answers come from its own knowledge only and may miss details.";

/** Shown with every quick check, whatever the AI says about itself. */
export const QUICK_CAVEAT = "A quick check searches less than a full guide, so it can miss things.";

const UNCONFIRMED_NOTE = "No source the AI found confirmed this.";

/** The AI couldn't tell what was in the photo, or the typed title matched nothing. */
export class NotFoundError extends Error {
  constructor() {
    super("We couldn't tell what this is. Try a clearer photo of the front cover, or type the title.");
    this.name = "NotFoundError";
  }
}

/**
 * The evidence rules for a quick check, as for full guides (see applyEvidenceRules):
 * - "no" or "none" needs a named source from a real search, else it becomes "unsure" or "unknown"
 *   (and the source it named, which no search confirmed, is dropped);
 * - confidence is "low" without a search and at most "medium" with one, since a quick check searches
 *   less than a full guide;
 * - the check lists the web pages the search actually read.
 */
export function applyQuickEvidenceRules(
  draft: QuickDraft,
  search: Pick<GroundedResult, "sources"> | null,
  noSearchCaveat = QUICK_NOT_SEARCHED_CAVEAT,
): QuickReport {
  const confirmed = (source: string) => !!search && !unsupported(source);
  const unverified: string[] = [];
  const unconfirmed = (note: string) => (note ? `${UNCONFIRMED_NOTE} The AI's own impression: ${note}` : UNCONFIRMED_NOTE);

  const questions = { ...draft.questions };
  for (const id of Object.keys(QUICK_QUESTIONS) as (keyof typeof QUICK_QUESTIONS)[]) {
    const q = questions[id];
    if (q.answer === "no" && !confirmed(q.source)) questions[id] = { answer: "unsure", note: unconfirmed(q.note), source: "" };
    if (questions[id].answer === "unsure") unverified.push(QUICK_QUESTIONS[id]);
  }
  const levels = { ...draft.levels };
  for (const id of Object.keys(QUICK_LEVELS) as (keyof typeof QUICK_LEVELS)[]) {
    const l = levels[id];
    if (l.level === "none" && !confirmed(l.source)) levels[id] = { level: "unknown", note: unconfirmed(l.note), source: "" };
    if (levels[id].level === "unknown") unverified.push(QUICK_LEVELS[id]);
  }

  const { found: _found, ...rest } = draft;
  const caveats = [draft.caveats];
  let confidence = draft.confidence === "high" ? "medium" : draft.confidence;
  if (!search) {
    confidence = "low";
    caveats.unshift(noSearchCaveat);
  } else if (unverified.length > 0) {
    caveats.push(`Not confirmed by any source: ${unverified.join(", ")}.`);
  }
  return {
    ...rest,
    kind: "quick",
    method: "search",
    questions,
    levels,
    confidence,
    caveats: caveats.filter(Boolean).join(" "),
    sources: search?.sources ?? [],
  };
}

/**
 * A quick check: a dashboard of answers in one step, with no confirm step.
 * - Level 1 with a provider that has a Decisions API (Gemini): the identify model reads the cover,
 *   then the decisions model answers. If that fails for any reason but a bad key or the network,
 *   it falls back to level 2's search check.
 * - Level 1 otherwise: the search check below with level 1's identify model (the cheap one).
 * - Level 2: one request that reads the cover, runs a quick web search and answers the questions.
 *
 * Given an `identification` instead of a photo or typed title (a background scan, whose cover was read
 * in the page first), it skips identifying and checks that work.
 */
export interface QuickInput {
  image?: AiImage;
  typedQuery?: string;
  identification?: Identification;
}

export async function quickCheck(
  settings: AiSettings,
  level: 1 | 2,
  input: QuickInput,
  signal?: AbortSignal,
): Promise<Produced<QuickReport>> {
  const provider = PROVIDERS[settings.provider];
  if (level === 1) {
    if (provider.decide && chainFor(settings.routing, "quick1.decide").length > 0) {
      try {
        return await decisionsCheck(settings, input, signal);
      } catch (error) {
        // A bad key or a lost connection would fail the other way too, and the included AI's own
        // refusals (the daily limit, ...) would refuse that as well. Anything else (the decisions
        // model isn't available to this key, a refusal, an odd answer) falls back to the search below.
        if (!(error instanceof ProviderError) || error.kind === "auth" || error.kind === "network") throw error;
        if (settings.canFallBack?.(error) === false) throw error;
      }
    } else {
      return searchCheck(settings, "quick1.identify", input, signal);
    }
  }
  return searchCheck(settings, "quick2.check", input, signal);
}

/** The quick check in one request that searches the web (see quickCheck). */
async function searchCheck(
  settings: AiSettings,
  task: "quick1.identify" | "quick2.check",
  input: QuickInput,
  signal?: AbortSignal,
): Promise<Produced<QuickReport>> {
  const provider = PROVIDERS[settings.provider];
  const req = {
    system: QUICK_SYSTEM,
    effort: "low" as const,
    userText: input.identification ? quickUserTextFor(input.identification) : quickUserText(input.typedQuery ?? null),
    image: input.identification ? undefined : input.image,
    schemaName: "quick_check",
    jsonSchema: quickJson,
    maxSearches: MAX_QUICK_SEARCHES,
  };
  const { value, model } = await runTask(
    settings,
    task,
    async (opts) => {
      let result: GroundedResult;
      let noSearchCaveat = QUICK_NOT_SEARCHED_CAVEAT;
      try {
        result = await provider.generateWithSearch(req, opts);
      } catch (error) {
        // A key without search quota (429), or a model that can't search and answer in JSON together (400):
        // answer from the model's own knowledge instead, and say so.
        if (!(error instanceof ProviderError) || (error.kind !== "rate_limit" && error.kind !== "bad_request")) throw error;
        result = { value: await provider.generate(req, opts), sources: [], queries: [] };
        noSearchCaveat = QUICK_NO_SEARCH_CAVEAT;
      }
      return { result, noSearchCaveat, draft: validate(QuickDraft, result.value, provider.label) };
    },
    signal,
  );
  // An answer without a single search is only the model's memory; don't present it as researched.
  const searched = value.result.queries.length > 0 || value.result.sources.length > 0;
  if (!value.draft.found || !value.draft.media.title.trim()) throw new NotFoundError();
  return { value: applyQuickEvidenceRules(value.draft, searched ? value.result : null, value.noSearchCaveat), model };
}

/** Probabilities of 0 to 1, as the Decisions API sends them. */
const Probability = z.number().min(0).max(1);
const NoulAnswer = z.looseObject({ type: z.literal("noul"), noul: Probability });
const ScoreAnswer = z.looseObject({ type: z.literal("score"), score: z.number(), probabilities: z.record(z.string(), Probability) });
const ChoiceAnswer = z.looseObject({ type: z.literal("choice"), choice: z.string(), probabilities: z.record(z.string(), Probability) });
export const DecisionAnswers = z.looseObject({
  ...Object.fromEntries(Object.keys(QUICK_QUESTIONS).map((k) => [k, NoulAnswer])),
  ...Object.fromEntries(Object.keys(QUICK_LEVELS).map((k) => [k, ScoreAnswer])),
  age: ChoiceAnswer,
  faith: ScoreAnswer,
}) as unknown as z.ZodType<
  Record<keyof typeof QUICK_QUESTIONS, z.infer<typeof NoulAnswer>> &
    Record<keyof typeof QUICK_LEVELS | "faith", z.infer<typeof ScoreAnswer>> & { age: z.infer<typeof ChoiceAnswer> }
>;
export type DecisionAnswers = z.infer<typeof DecisionAnswers>;

/** "Yes" from this likelihood up; "No" only at or below NO_AT (a wrong "no" misleads most); else "Not sure". */
export const YES_AT = 0.6;
export const NO_AT = 0.1;
/** "None" only when the model is at least this sure; otherwise the level is "Not verified". */
export const NONE_AT = 0.9;
/** The suggested age covers at least this share of the model's probability (it errs older). */
const AGE_COVERAGE = 0.75;

export const DECISIONS_CAVEAT =
  "Answered by Gemini Decision 1 from what it already knows about this title. It doesn't search the web or explain its answers, so these are likelihoods, not checked facts.";

const LEVELS = ["none", "mild", "moderate", "significant"] as const;
const pct = (p: number) => `${Math.round(p * 100)}%`;

function listText(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/**
 * Turns the Decisions API's probabilities into a quick check. The rules lean the same way as the
 * evidence rules elsewhere: "No" and "None" need a confident model, the suggested age errs older,
 * and the whole check is low confidence, because no web search backs it.
 */
export function decisionsToQuickReport(id: Identification, answers: DecisionAnswers): QuickReport {
  const unsure: string[] = [];
  const questions = Object.fromEntries(
    (Object.keys(QUICK_QUESTIONS) as (keyof typeof QUICK_QUESTIONS)[]).map((key) => {
      const p = answers[key].noul;
      const answer = p >= YES_AT ? "yes" : p <= NO_AT ? "no" : "unsure";
      if (answer === "unsure") unsure.push(QUICK_QUESTIONS[key]);
      return [key, { answer, note: `Likelihood: ${pct(p)}.`, source: "" }];
    }),
  ) as QuickReport["questions"];

  const levels = Object.fromEntries(
    (Object.keys(QUICK_LEVELS) as (keyof typeof QUICK_LEVELS)[]).map((key) => {
      const ranked = LEVELS.map((level, i) => ({ level, p: answers[key].probabilities[String(i)] ?? 0 })).sort((a, b) => b.p - a.p);
      const [top, next] = ranked as [(typeof ranked)[0], (typeof ranked)[0]];
      const maybe = next.p >= 0.2 ? `, but it could be ${next.level} (${pct(next.p)})` : "";
      if (top.level === "none" && top.p < NONE_AT) {
        unsure.push(QUICK_LEVELS[key]);
        return [key, { level: "unknown", note: `Probably none (${pct(top.p)})${maybe}.`, source: "" }];
      }
      return [key, { level: top.level, note: `Most likely ${top.level} (${pct(top.p)})${maybe}.`, source: "" }];
    }),
  ) as QuickReport["levels"];

  let covered = 0;
  let suggestedMinimumAge = 18;
  for (const [key, age] of Object.entries(DECISION_AGES).sort((a, b) => a[1] - b[1])) {
    covered += answers.age.probabilities[key] ?? 0;
    if (covered >= AGE_COVERAGE) {
      suggestedMinimumAge = age;
      break;
    }
  }

  const faith = FAITH_LEVELS[Math.min(FAITH_LEVELS.length - 1, Math.max(0, Math.round(answers.faith.score)))]!;
  // Lower-case only the first letter, so "Mocks God or faith" keeps its capital G.
  const lower = (label: string) => label.charAt(0).toLowerCase() + label.slice(1);
  const flagged = [
    ...(Object.keys(QUICK_QUESTIONS) as (keyof typeof QUICK_QUESTIONS)[]).filter((k) => questions[k].answer === "yes").map((k) => lower(QUICK_QUESTIONS[k])),
    ...(Object.keys(QUICK_LEVELS) as (keyof typeof QUICK_LEVELS)[])
      .filter((k) => levels[k].level === "moderate" || levels[k].level === "significant")
      .map((k) => `${levels[k].level} ${lower(QUICK_LEVELS[k])}`),
  ];
  const age = suggestedMinimumAge >= 18 ? "Adults only." : `Suggested for ages ${suggestedMinimumAge}+.`;

  return {
    kind: "quick",
    method: "decisions",
    media: { title: id.title, creator: id.creator, mediaType: id.mediaType, year: id.year },
    officialRating: "",
    suggestedMinimumAge,
    questions,
    levels,
    faith: `The AI rates its message as ${faith}.`,
    bottomLine: flagged.length ? `Likely: ${listText(flagged)}. ${age}` : `Nothing major flagged. ${age}`,
    confidence: "low",
    caveats: [DECISIONS_CAVEAT, unsure.length ? `Not sure about: ${unsure.join(", ")}.` : ""].filter(Boolean).join(" "),
    sources: [],
  };
}

/** Level 1 with Gemini: the identify model reads the cover, then the Decisions API answers about that title. */
async function decisionsCheck(
  settings: AiSettings,
  input: QuickInput,
  signal?: AbortSignal,
): Promise<Produced<QuickReport>> {
  const provider = PROVIDERS[settings.provider];
  const id = input.identification ?? (await identifyMedia(settings, "quick1.identify", input, signal));
  if (!id.found || !id.title.trim()) throw new NotFoundError();
  const { value, model } = await runTask(
    settings,
    "quick1.decide",
    async (opts) => validate(DecisionAnswers, await provider.decide!({ input: decisionInput(id), questions: decisionQuestions() }, opts), provider.label),
    signal,
  );
  return { value: decisionsToQuickReport(id, value), model };
}

/** One earlier question and its answer, sent with the next question so it can refer back. */
export interface FollowUpTurn {
  question: string;
  answer: string;
}

/** A follow-up question's answer. Shown under the guide; never saved or shared. */
export interface FollowUpAnswer {
  answer: string;
  /** False when the AI turned the question down as off topic. */
  onTopic: boolean;
  /** Pages the AI read for this answer. */
  sources: Source[];
  /** Whether the AI searched the web (else it answered from the guide and its own knowledge). */
  searched: boolean;
}

/** Most sources shown under one answer. */
const FOLLOW_UP_SOURCES = 5;

/**
 * Answers a follow-up question about a guide or quick check, in one request: the guide as plain text,
 * the last few questions and answers, and the question. With searches allowed, the model may search
 * the web first; if the provider refuses the search, it answers without and says so.
 * `guide` is the key the included AI counts questions per guide by (see followUpGuideKey).
 */
export async function askFollowUp(
  settings: AiSettings,
  input: { report: AnyReport; guide: string; history: FollowUpTurn[]; question: string; maxSearches: number },
  signal?: AbortSignal,
): Promise<Produced<FollowUpAnswer>> {
  const provider = PROVIDERS[settings.provider];
  const canSearch = input.maxSearches > 0;
  const req = {
    system: followUpSystem(canSearch),
    effort: "low" as const,
    userText: followUpUserText(reportToText(input.report), input.history, input.question),
    schemaName: "follow_up_answer",
    jsonSchema: followUpJson,
    maxSearches: input.maxSearches,
  };
  const task: TaskId = "followup.answer";
  const { value, model } = await withFallback(
    chainFor(settings.routing, task),
    async (link, prior) => {
      const opts = callOpts(settings, task, link, prior, signal, input.guide);
      let result: GroundedResult = { value: null, sources: [], queries: [] };
      if (canSearch) {
        try {
          result = await provider.generateWithSearch(req, opts);
        } catch (error) {
          // No search quota (429), or a model that can't search and answer in JSON together (400).
          if (!(error instanceof ProviderError) || (error.kind !== "rate_limit" && error.kind !== "bad_request")) throw error;
          result.value = await provider.generate(req, opts);
        }
      } else {
        result.value = await provider.generate(req, opts);
      }
      return { result, draft: validate(FollowUpDraft, result.value, provider.label) };
    },
    settings.canFallBack,
  );
  const answer = value.draft.answer.trim();
  if (!answer) throw new ProviderError(`${provider.label} returned an empty answer. Try again.`, "bad_output");
  const searched = value.result.queries.length > 0 || value.result.sources.length > 0;
  return {
    value: { answer, onTopic: value.draft.onTopic, sources: value.result.sources.slice(0, FOLLOW_UP_SOURCES), searched },
    model,
  };
}
