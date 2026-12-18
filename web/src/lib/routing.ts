import { PROVIDERS, ProviderError, type ProviderId } from "./providers";

/**
 * The scan page's speed/quality slider and the models behind each stop.
 *
 *   1 Quickest:   quick check. The identify model reads the cover, then (Gemini) the Decisions API
 *                 answers from what it knows; providers without one search with the identify model.
 *   2 Quick:      quick check in one request that searches the web (grounded), with sources.
 *   3 Thorough:   full guide (confirm step, research, write-up) with a lighter review model.
 *   4 Best:       full guide with the strongest review model.
 *
 * Stop 2 has a second task for background scans (included AI): reading the cover in the page
 * ("quick2.identify"), so the check that runs on the server gets only the title, never the photo.
 *
 * One task belongs to no stop: answering follow-up questions about a guide or quick check
 * ("followup.answer"), which searches and answers in one request, like stop 2.
 *
 * With the included AI, an admin sets each task's model and fallback, and one global fallback, on
 * /admin (functions/src/routing.ts has the same task list and the defaults). With a person's own
 * key, their two models from AI settings stand in (see byoRouting).
 */
export const LEVELS = [1, 2, 3, 4] as const;
export type Level = (typeof LEVELS)[number];
export const DEFAULT_LEVEL: Level = 3;

export const TASK_IDS = [
  "quick1.identify",
  "quick1.decide",
  "quick2.identify",
  "quick2.check",
  "full3.identify",
  "full3.review",
  "full4.identify",
  "full4.review",
  "followup.answer",
] as const;
export type TaskId = (typeof TASK_IDS)[number];

export interface TaskModels {
  model: string;
  fallback: string;
}

export interface Routing {
  tasks: Record<TaskId, TaskModels>;
  globalFallback: string;
}

export const isQuickLevel = (level: Level) => level <= 2;

/** Names and one-line descriptions for the slider and the admin page. */
export const LEVEL_INFO: Record<Level, { name: string; kind: string; summary: string }> = {
  1: { name: "Quickest", kind: "Quick check", summary: "Fast check from AI memory—no web search. Takes a couple seconds." },
  2: { name: "Quick + Web", kind: "Quick check", summary: "Key takeaways from a quick web search, with sources. Takes about 10 seconds." },
  3: { name: "Standard Guide", kind: "Full guide", summary: "Complete guide from a standard web search using a faster model. Takes about 15 seconds." },
  4: { name: "Deep Guide", kind: "Full guide", summary: "In-depth web research with our best model, ready to share. Takes about a minute." },
};

/** Each task's stop (null for follow-up questions, which belong to none) and what it does. */
export const TASK_INFO: Record<TaskId, { level: Level | null; step: string }> = {
  "quick1.identify": { level: 1, step: "Identify the title" },
  "quick1.decide": { level: 1, step: "Answer the questions (Decisions API)" },
  "quick2.identify": { level: 2, step: "Identify the title (background scans, from a photo)" },
  "quick2.check": { level: 2, step: "Identify, search and answer" },
  "full3.identify": { level: 3, step: "Identify the title" },
  "full3.review": { level: 3, step: "Research and write the guide" },
  "full4.identify": { level: 4, step: "Identify the title" },
  "full4.review": { level: 4, step: "Research and write the guide" },
  "followup.answer": { level: null, step: "Search and answer" },
};

/** A person's own key: their identify and review models stand in for the admin's routing, with no fallbacks. */
export function byoRouting(provider: ProviderId, model: string, reviewModel: string): Routing {
  const t = (m: string): TaskModels => ({ model: m, fallback: "" });
  return {
    tasks: {
      "quick1.identify": t(model),
      "quick1.decide": t(PROVIDERS[provider].decisionModel ?? ""),
      "quick2.identify": t(model),
      "quick2.check": t(reviewModel),
      "full3.identify": t(model),
      "full3.review": t(model),
      "full4.identify": t(model),
      "full4.review": t(reviewModel),
      "followup.answer": t(reviewModel),
    },
    globalFallback: "",
  };
}

/** One model of a task's chain, and which one it is. */
export interface ChainLink {
  model: string;
  attempt: "primary" | "fallback" | "global";
}

/**
 * The models to try for a task, in order: its own, its fallback, then the global fallback (except
 * for the decisions step, whose models must be Decisions API models). Repeats are skipped.
 */
export function chainFor(routing: Routing, task: TaskId): ChainLink[] {
  const { model, fallback } = routing.tasks[task];
  const links: ChainLink[] = [
    { model, attempt: "primary" },
    { model: fallback, attempt: "fallback" },
    ...(task === "quick1.decide" ? [] : [{ model: routing.globalFallback, attempt: "global" as const }]),
  ];
  const seen = new Set<string>();
  return links.filter((l) => {
    const m = l.model.trim();
    if (!m || seen.has(m)) return false;
    seen.add(m);
    return true;
  });
}

/**
 * Whether a failure is the model's, so another model might do better: it's gone or unknown (404),
 * the provider failed or is overloaded (5xx), refused the request's shape (400), or its answer was
 * unusable. Not a bad key, billing, quota, the network, or a cancel, which another model can't fix.
 */
export function isModelFailure(error: unknown): boolean {
  if (!(error instanceof ProviderError)) return false;
  return ["other", "unavailable", "bad_request", "bad_output", "truncated", "refused"].includes(error.kind);
}

/** Failures the app finds in an answer the provider sent without an error; the proxy can't see these itself. */
const CLIENT_SIDE = new Set(["bad_output", "truncated", "refused"]);

/** Tags a request with its task, for the included AI's model-health report (see functions/src/aiProxy.ts). */
export interface RequestTags {
  task: TaskId;
  attempt: ChainLink["attempt"];
  /** "<model> <reason>" when the previous model's answer was unusable. */
  priorFailure?: string;
  /** Follow-up questions: which guide the question is about (see followUpGuideKey), for the per-guide limit. */
  guide?: string;
}

/** Wraps a fetch so each request carries its tags as headers (included AI only; providers would refuse them). */
export function taggedFetch(base: typeof fetch, tags: RequestTags): typeof fetch {
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set("x-cms-task", tags.task);
    headers.set("x-cms-attempt", tags.attempt);
    if (tags.priorFailure) headers.set("x-cms-prior-failure", tags.priorFailure);
    if (tags.guide) headers.set("x-cms-guide", tags.guide);
    return base(input, { ...init, headers });
  }) as typeof fetch;
}

/**
 * Runs one step with each model of its chain in turn until one works. A failure that isn't the
 * model's (see isModelFailure), or a veto from `canFallBack` (the included AI's own refusals, such as
 * the daily limit), stops at once. Returns the result and the model that produced it.
 */
export async function withFallback<T>(
  chain: ChainLink[],
  run: (link: ChainLink, priorFailure: string | undefined) => Promise<T>,
  canFallBack: (error: unknown) => boolean = () => true,
): Promise<{ value: T; model: string }> {
  if (chain.length === 0) throw new ProviderError("No model is set for this step. Ask an admin to choose one.", "other");
  let priorFailure: string | undefined;
  for (let i = 0; ; i++) {
    const link = chain[i]!;
    try {
      return { value: await run(link, priorFailure), model: link.model };
    } catch (error) {
      if (i === chain.length - 1 || !isModelFailure(error) || !canFallBack(error)) throw error;
      const kind = (error as ProviderError).kind;
      priorFailure = CLIENT_SIDE.has(kind) ? `${link.model} ${kind}` : undefined;
    }
  }
}
