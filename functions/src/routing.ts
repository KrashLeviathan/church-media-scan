import type { ProviderId } from "./config.js";

/**
 * Which model the included AI uses for each part of each scan level, with fallbacks.
 *
 * The scan page has a four-stop slider. Stops 1 and 2 run a quick check, stops 3 and 4 a full
 * guide. Each stop's steps ("tasks") have a model and an optional fallback, and one global fallback
 * is tried last for every task except the decisions step (which needs a Decisions API model).
 * Admins edit all of these on /admin; these are the defaults. The web app has the same table
 * (web/src/lib/routing.ts). One task isn't a stop's: answering follow-up questions about a guide or
 * quick check ("followup.answer"), which searches the web and answers in one request, like stop 2.
 */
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

/** How /admin names each task, for error messages. */
const TASK_LABELS: Record<TaskId, string> = {
  "quick1.identify": "Quickest · Identify the title",
  "quick1.decide": "Quickest · Answer the questions",
  "quick2.identify": "Quick + Web · Identify the title (background scans)",
  "quick2.check": "Quick + Web · Identify, search and answer",
  "full3.identify": "Standard Guide · Identify the title",
  "full3.review": "Standard Guide · Research and write the guide",
  "full4.identify": "Deep Guide · Identify the title",
  "full4.review": "Deep Guide · Research and write the guide",
  "followup.answer": "Follow-up questions · Search and answer",
};

export interface TaskModels {
  /** "" for none (only the decisions step may be empty: the provider has no Decisions API). */
  model: string;
  /** Tried when `model` fails; "" for none. */
  fallback: string;
}

export interface Routing {
  tasks: Record<TaskId, TaskModels>;
  /** Tried last, after a task's own fallback, for every task but the decisions step. "" for none. */
  globalFallback: string;
}

const DEFAULTS: Record<ProviderId, Routing> = {
  gemini: {
    tasks: {
      "quick1.identify": { model: "gemini-3.5-flash-lite", fallback: "" },
      "quick1.decide": { model: "gemini-decision-1", fallback: "" },
      "quick2.identify": { model: "gemini-3.5-flash-lite", fallback: "" },
      "quick2.check": { model: "gemini-3-flash-preview", fallback: "gemini-3.5-flash-lite" },
      "full3.identify": { model: "gemini-3.5-flash-lite", fallback: "" },
      "full3.review": { model: "gemini-3.5-flash-lite", fallback: "" },
      "full4.identify": { model: "gemini-3.5-flash-lite", fallback: "" },
      "full4.review": { model: "gemini-3.8-flash", fallback: "gemini-3.5-flash" },
      "followup.answer": { model: "gemini-3-flash-preview", fallback: "gemini-3.5-flash-lite" },
    },
    globalFallback: "gemini-3.1-flash-lite",
  },
  anthropic: {
    tasks: {
      "quick1.identify": { model: "claude-haiku-5-5", fallback: "" },
      "quick1.decide": { model: "", fallback: "" },
      "quick2.identify": { model: "claude-haiku-5-5", fallback: "" },
      "quick2.check": { model: "claude-sonnet-5-5", fallback: "" },
      "full3.identify": { model: "claude-haiku-5-5", fallback: "" },
      "full3.review": { model: "claude-sonnet-5-5", fallback: "" },
      "full4.identify": { model: "claude-haiku-5-5", fallback: "" },
      "full4.review": { model: "claude-opus-5-5", fallback: "claude-sonnet-5-5" },
      "followup.answer": { model: "claude-sonnet-5-5", fallback: "" },
    },
    globalFallback: "claude-haiku-4-5",
  },
  openai: {
    tasks: {
      "quick1.identify": { model: "gpt-5.4-mini", fallback: "" },
      "quick1.decide": { model: "", fallback: "" },
      "quick2.identify": { model: "gpt-5.4-mini", fallback: "" },
      "quick2.check": { model: "gpt-5.5", fallback: "" },
      "full3.identify": { model: "gpt-5.4-mini", fallback: "" },
      "full3.review": { model: "gpt-5.4-mini", fallback: "" },
      "full4.identify": { model: "gpt-5.4-mini", fallback: "" },
      "full4.review": { model: "gpt-5.5", fallback: "gpt-5.4" },
      "followup.answer": { model: "gpt-5.5", fallback: "" },
    },
    globalFallback: "gpt-5-mini",
  },
};

/**
 * The default routing for a provider. The older deploy settings, if set, still pick the starting
 * models: MANAGED_AI_MODEL for identifying, MANAGED_AI_REVIEW_MODEL for the best guide, and
 * MANAGED_AI_DECISION_MODEL for the decisions step.
 */
export function defaultRouting(provider: ProviderId, overrides: { model?: string; reviewModel?: string; decisionModel?: string | null } = {}): Routing {
  const base = DEFAULTS[provider];
  const tasks = structuredClone(base.tasks);
  if (overrides.model) for (const t of ["quick1.identify", "quick2.identify", "full3.identify", "full4.identify"] as const) tasks[t].model = overrides.model;
  if (overrides.reviewModel) tasks["full4.review"].model = overrides.reviewModel;
  if (overrides.decisionModel) tasks["quick1.decide"].model = overrides.decisionModel;
  return { tasks, globalFallback: base.globalFallback };
}

const MODEL_NAME = /^[\w.-]{1,100}$/;

/**
 * Checks an admin's routing; returns it cleaned up, or an error. A task the admin page didn't send
 * (a page from before the task existed) keeps its models from `current`.
 */
export function parseRouting(value: unknown, provider: ProviderId, current?: Routing): Routing | string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "routing must be an object.";
  const v = value as { tasks?: unknown; globalFallback?: unknown };
  if (!v.tasks || typeof v.tasks !== "object") return "routing.tasks must be an object.";
  const name = (s: unknown, what: string, required: boolean): string | { error: string } => {
    const n = typeof s === "string" ? s.trim() : s === undefined || s === null ? "" : null;
    if (n === null) return { error: `${what} must be a model name.` };
    if (!n) return required ? { error: `${what} needs a model.` } : "";
    return MODEL_NAME.test(n) ? n : { error: `${what}: "${n.slice(0, 100)}" isn't a valid model name.` };
  };
  const tasks = {} as Record<TaskId, TaskModels>;
  for (const id of TASK_IDS) {
    const sent = (v.tasks as Record<string, unknown>)[id] as { model?: unknown; fallback?: unknown } | undefined;
    const t = sent === undefined && current ? current.tasks[id] : sent;
    // Only the decisions step may be left empty, and only with a provider that has no Decisions API.
    const model = name(t?.model, TASK_LABELS[id], id !== "quick1.decide" || provider === "gemini");
    const fallback = name(t?.fallback, `${TASK_LABELS[id]} (fallback)`, false);
    if (typeof model !== "string") return model.error;
    if (typeof fallback !== "string") return fallback.error;
    tasks[id] = { model, fallback: model ? fallback : "" };
  }
  const globalFallback = name(v.globalFallback, "Global fallback", false);
  if (typeof globalFallback !== "string") return globalFallback.error;
  return { tasks, globalFallback };
}

/** The models the proxy may forward: decisions-endpoint models, and every other model in the routing. */
export function allowedModels(routing: Routing): { generate: Set<string>; decide: Set<string> } {
  const generate = new Set<string>();
  const decide = new Set<string>();
  for (const id of TASK_IDS) {
    const { model, fallback } = routing.tasks[id];
    const into = id === "quick1.decide" ? decide : generate;
    for (const m of [model, fallback]) if (m) into.add(m);
  }
  if (routing.globalFallback) generate.add(routing.globalFallback);
  return { generate, decide };
}

/** Every model the routing names, for the price check on /admin. */
export function routingModels(routing: Routing): string[] {
  const { generate, decide } = allowedModels(routing);
  return [...new Set([...generate, ...decide])];
}
