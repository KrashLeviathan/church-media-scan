import { describe, expect, it, vi } from "vitest";
import { ProviderError } from "./providers";
import { byoRouting, chainFor, withFallback, type Routing } from "./routing";
import { analyzeMedia, askFollowUp, quickCheck, type AiSettings } from "./scan";
import { sampleIdentification, sampleQuickDraft, sampleReport } from "./testFixtures";

const routing = (): Routing => ({
  tasks: {
    "quick1.identify": { model: "lite", fallback: "" },
    "quick2.identify": { model: "lite", fallback: "" },
    "quick1.decide": { model: "decision-1", fallback: "decision-1" },
    "quick2.check": { model: "flash-preview", fallback: "lite" },
    "full3.identify": { model: "lite", fallback: "" },
    "full3.review": { model: "lite", fallback: "" },
    "full4.identify": { model: "lite", fallback: "" },
    "full4.review": { model: "flash", fallback: "flash-old" },
    "followup.answer": { model: "flash-preview", fallback: "lite" },
  },
  globalFallback: "lite-old",
});

describe("chainFor", () => {
  it("tries the task's model, its fallback, then the global fallback, skipping blanks and repeats", () => {
    const r = routing();
    expect(chainFor(r, "quick2.check")).toEqual([
      { model: "flash-preview", attempt: "primary" },
      { model: "lite", attempt: "fallback" },
      { model: "lite-old", attempt: "global" },
    ]);
    expect(chainFor(r, "quick1.identify").map((l) => l.model)).toEqual(["lite", "lite-old"]);
    // The decisions step never falls back to a model that can't answer decisions.
    expect(chainFor(r, "quick1.decide")).toEqual([{ model: "decision-1", attempt: "primary" }]);
    expect(chainFor({ ...r, globalFallback: "" }, "full3.review").map((l) => l.model)).toEqual(["lite"]);
  });

  it("uses a person's own two models, with no fallbacks", () => {
    const r = byoRouting("gemini", "id-model", "review-model");
    expect(r.tasks["quick1.decide"].model).toBe("gemini-decision-1");
    expect(r.tasks["quick2.check"].model).toBe("review-model");
    expect(r.tasks["full3.review"].model).toBe("id-model");
    expect(r.tasks["full4.review"].model).toBe("review-model");
    expect(r.tasks["followup.answer"].model).toBe("review-model");
    expect(byoRouting("openai", "a", "b").tasks["quick1.decide"].model).toBe("");
  });
});

describe("withFallback", () => {
  const chain = chainFor(routing(), "quick2.check");

  it("moves on when the model fails, and says why when the provider didn't", async () => {
    const run = vi.fn(async (link: { model: string }, prior: string | undefined) => {
      if (link.model === "flash-preview") throw new ProviderError("gone", "other");
      if (link.model === "lite") throw new ProviderError("odd", "bad_output");
      return prior;
    });
    await expect(withFallback(chain, run)).resolves.toEqual({ value: "lite bad_output", model: "lite-old" });
    // A 404 is the provider's to report (the proxy records it), so it isn't passed on.
    expect(run.mock.calls.map((c) => c[1])).toEqual([undefined, undefined, "lite bad_output"]);
  });

  it("stops at once for failures another model can't fix, or when told not to fall back", async () => {
    for (const kind of ["auth", "billing", "rate_limit", "network"] as const) {
      const run = vi.fn(async () => {
        throw new ProviderError("no", kind);
      });
      await expect(withFallback(chain, run)).rejects.toMatchObject({ kind });
      expect(run).toHaveBeenCalledTimes(1);
    }
    const run = vi.fn(async () => {
      throw new ProviderError("busy", "unavailable");
    });
    await expect(withFallback(chain, run, () => false)).rejects.toMatchObject({ kind: "unavailable" });
    expect(run).toHaveBeenCalledTimes(1);
    await expect(withFallback(chain, run)).rejects.toMatchObject({ kind: "unavailable" });
    expect(run).toHaveBeenCalledTimes(4);
  });
});

/** A fake Gemini that fails the models in `broken` with a 404 and answers the rest. */
function gemini(broken: string[]) {
  const calls: { model: string; headers: Headers }[] = [];
  const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const model = /models\/([\w.-]+):/.exec(url)?.[1] ?? "";
    calls.push({ model, headers: new Headers(init?.headers) });
    if (broken.includes(model)) return new Response("{}", { status: 404 });
    const body = String(init?.body);
    const grounded = body.includes("googleSearch");
    const text = body.includes("follow-up questions")
      ? JSON.stringify({ onTopic: true, answer: "Plugged In says the battle scenes are brief." })
      : body.includes("quick answers")
      ? JSON.stringify(sampleQuickDraft)
      : grounded
        ? "Notes: Plugged In says it's mild."
        : JSON.stringify(body.includes("You identify") ? sampleIdentification : sampleReport);
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: { parts: [{ text }] },
            ...(grounded ? { groundingMetadata: { webSearchQueries: ["q"], groundingChunks: [{ web: { uri: "https://www.pluggedin.com/x", title: "pluggedin.com" } }] } } : {}),
          },
        ],
      }),
      { status: 200 },
    );
  });
  return { f: f as unknown as typeof fetch, calls };
}

describe("scan levels with fallbacks", () => {
  it("level 2 falls back from a missing model, tagging each request for the included AI", async () => {
    const { f, calls } = gemini(["flash-preview"]);
    const settings: AiSettings = { provider: "gemini", apiKey: "k", routing: routing(), fetch: f, tagRequests: true };
    const { value, model } = await quickCheck(settings, 2, { typedQuery: "Narnia" });
    expect(model).toBe("lite");
    expect(value.kind).toBe("quick");
    expect(calls.map((c) => [c.model, c.headers.get("x-cms-task"), c.headers.get("x-cms-attempt")])).toEqual([
      ["flash-preview", "quick2.check", "primary"],
      ["lite", "quick2.check", "fallback"],
    ]);
  });

  it("doesn't tag requests with a person's own key", async () => {
    const { f, calls } = gemini([]);
    await quickCheck({ provider: "gemini", apiKey: "k", routing: routing(), fetch: f }, 2, { typedQuery: "Narnia" });
    expect(calls[0]!.headers.get("x-cms-task")).toBeNull();
  });

  it("a full guide writes with the model that did the research", async () => {
    const { f, calls } = gemini(["flash"]);
    const settings: AiSettings = { provider: "gemini", apiKey: "k", routing: routing(), fetch: f, tagRequests: true };
    const { model } = await analyzeMedia(settings, "full4.review", sampleIdentification, [], "Prompt");
    expect(model).toBe("flash-old");
    expect(calls.map((c) => c.model)).toEqual(["flash", "flash-old", "flash-old"]);
  });
});

describe("follow-up questions", () => {
  const input = { report: sampleReport, guide: "g-0123456789abcdef", history: [], question: "Is the battle scary?", maxSearches: 2 };

  it("search and answer with the follow-up task's models, tagged with the guide for the included AI", async () => {
    const { f, calls } = gemini(["flash-preview"]);
    const settings: AiSettings = { provider: "gemini", apiKey: "k", routing: routing(), fetch: f, tagRequests: true };
    const { value, model } = await askFollowUp(settings, input);
    expect(model).toBe("lite");
    expect(value).toEqual({
      answer: "Plugged In says the battle scenes are brief.",
      onTopic: true,
      sources: [{ title: "pluggedin.com", url: "https://www.pluggedin.com/x" }],
      searched: true,
    });
    expect(calls.map((c) => [c.model, c.headers.get("x-cms-task"), c.headers.get("x-cms-attempt"), c.headers.get("x-cms-guide")])).toEqual([
      ["flash-preview", "followup.answer", "primary", "g-0123456789abcdef"],
      ["lite", "followup.answer", "fallback", "g-0123456789abcdef"],
    ]);
  });

  it("answer without searching when the admin allows no searches", async () => {
    const { f } = gemini([]);
    const bodies: string[] = [];
    const spy = (async (url: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return f(url, init);
    }) as typeof fetch;
    const { value } = await askFollowUp({ provider: "gemini", apiKey: "k", routing: routing(), fetch: spy }, { ...input, maxSearches: 0 });
    expect(value.searched).toBe(false);
    expect(bodies[0]).not.toContain("googleSearch");
    expect(bodies[0]).toContain("can't search the web");
  });
});
