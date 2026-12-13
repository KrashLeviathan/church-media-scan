import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { BenchConfig, GroundTruth, ModelPrice, ModelSpec, Work } from "./types";

export const BENCH_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_DIR = resolve(BENCH_DIR, "..");
export const CORPUS_DIR = join(BENCH_DIR, "corpus");
export const TRUTH_DIR = join(CORPUS_DIR, "ground-truth");
export const RESULTS_DIR = join(BENCH_DIR, "results");

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;

export function loadConfig(): BenchConfig {
  return readJson<BenchConfig>(join(BENCH_DIR, "models.json"));
}

export function loadWorks(): Work[] {
  return readJson<Work[]>(join(CORPUS_DIR, "works.json"));
}

/** Ground truth by work id. Works without a file yet are simply missing from the map. */
export function loadGroundTruth(): Map<string, GroundTruth> {
  const out = new Map<string, GroundTruth>();
  if (!existsSync(TRUTH_DIR)) return out;
  for (const file of readdirSync(TRUTH_DIR).filter((f) => f.endsWith(".json")).sort()) {
    const gt = readJson<GroundTruth>(join(TRUTH_DIR, file));
    out.set(gt.id, gt);
  }
  return out;
}

export function priceOf(config: BenchConfig, model: string): ModelPrice | null {
  return config.models.find((m) => m.id === model)?.price ?? config.helperPrices[model] ?? null;
}

export function modelSpec(config: BenchConfig, model: string): ModelSpec | undefined {
  return config.models.find((m) => m.id === model);
}

/**
 * The Gemini key: GEMINI_API_KEY, else the local development key the app itself uses
 * (VITE_GEMINI_API_KEY in web/.env or web/.env.development.local). Never printed or written anywhere.
 */
export function geminiKey(): string {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY;
  for (const file of ["web/.env.development.local", "web/.env"]) {
    const path = join(REPO_DIR, file);
    if (!existsSync(path)) continue;
    const line = readFileSync(path, "utf8")
      .split("\n")
      .find((l) => l.startsWith("VITE_GEMINI_API_KEY="));
    const value = line?.slice("VITE_GEMINI_API_KEY=".length).trim();
    if (value) return value;
  }
  throw new Error("No Gemini key: set GEMINI_API_KEY, or VITE_GEMINI_API_KEY in web/.env.");
}
