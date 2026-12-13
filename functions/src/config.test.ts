import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

describe("MANAGED_AI_ENABLED", () => {
  it("is on only when set to true", () => {
    expect(loadConfig({ MANAGED_AI_ENABLED: "true" }).managedAiEnabled).toBe(true);
    expect(loadConfig({ MANAGED_AI_ENABLED: " TRUE " }).managedAiEnabled).toBe(true);
    expect(loadConfig({ MANAGED_AI_ENABLED: "false" }).managedAiEnabled).toBe(false);
    expect(loadConfig({ MANAGED_AI_ENABLED: "yes" }).managedAiEnabled).toBe(false);
  });

  it("is off when unset in production, even with a key in the environment", () => {
    expect(loadConfig({}).managedAiEnabled).toBe(false);
    expect(loadConfig({ MANAGED_AI_API_KEY: "sk-x" }).managedAiEnabled).toBe(false);
  });

  it("follows the key when unset in the emulator, and can still be switched off there", () => {
    expect(loadConfig({ FUNCTIONS_EMULATOR: "true" }).managedAiEnabled).toBe(false);
    expect(loadConfig({ FUNCTIONS_EMULATOR: "true", MANAGED_AI_API_KEY: "sk-x" }).managedAiEnabled).toBe(true);
    expect(loadConfig({ FUNCTIONS_EMULATOR: "true", MANAGED_AI_API_KEY: "sk-x", MANAGED_AI_ENABLED: "false" }).managedAiEnabled).toBe(false);
  });
});
