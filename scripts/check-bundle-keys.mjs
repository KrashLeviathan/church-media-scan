#!/usr/bin/env node
// Fails if anything shaped like an AI provider's API key ended up in the built web app.
//
// web/src/lib/settings.ts reads development keys (VITE_*_API_KEY) only when import.meta.env.DEV is
// true, so production builds drop them. This guards that: for example against a key put in
// web/.env or web/.env.local, which production builds also read, and then used outside that branch.
//
// Usage: node scripts/check-bundle-keys.mjs [dir ...]   (default: web/dist; run after npm run build)
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const PATTERNS = [
  ["Google API key", /AIza[0-9A-Za-z_-]{35}/g],
  ["Anthropic API key", /(?<![0-9A-Za-z_-])sk-ant-[0-9A-Za-z_-]{20,}/g],
  ["OpenAI API key", /(?<![0-9A-Za-z_-])sk-(?!ant-)(?:proj-)?[0-9A-Za-z_-]{20,}/g],
];

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else yield path;
  }
}

/** Enough to find the key, not enough to use it: the CI log is readable by anyone who can see the run. */
const mask = (key) => `${key.slice(0, 8)}…(${key.length} chars)`;

const dirs = process.argv.length > 2 ? process.argv.slice(2) : ["web/dist"];
let scanned = 0;
const found = [];
for (const dir of dirs) {
  try {
    statSync(dir);
  } catch {
    console.error(`${dir} does not exist: run npm run build first.`);
    process.exit(2);
  }
  for (const path of files(dir)) {
    scanned++;
    const text = readFileSync(path, "latin1"); // any byte sequence, including images
    for (const [kind, re] of PATTERNS) {
      for (const [match] of text.matchAll(re)) found.push(`${relative(".", path)}: ${kind} ${mask(match)}`);
    }
  }
}

if (found.length) {
  for (const line of found) console.error(`::error::${line}`);
  console.error("A key-like string is in the built web app. Remove it from web/.env* and rebuild.");
  process.exit(1);
}
console.log(`No key-like strings in ${scanned} files under ${dirs.join(", ")}.`);
