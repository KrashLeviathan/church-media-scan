import { describe, expect, it } from "vitest";
import { ai, api, lookup } from "./index.js";

// What `firebase deploy` reads for each function. See the comment on `api` in index.ts.
type Endpoint = { serviceAccountEmail?: string; secretEnvironmentVariables?: { key: string }[] };
const endpoint = (fn: unknown) => (fn as { __endpoint: Endpoint }).__endpoint;

describe("function deploy settings", () => {
  it("gives only `ai` the AI key", () => {
    expect(endpoint(ai).secretEnvironmentVariables).toEqual([{ key: "MANAGED_AI_API_KEY" }]);
    expect(endpoint(lookup).secretEnvironmentVariables).toBeUndefined();
  });

  it("clears any secret `api` had before, rather than leaving its secrets alone", () => {
    // An empty list, not a missing one: only then does the deploy remove a secret bound earlier.
    expect(endpoint(api).secretEnvironmentVariables).toEqual([]);
    expect(endpoint(api).serviceAccountEmail).toBe("api-fn@");
  });
});
