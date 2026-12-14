#!/usr/bin/env node
// Adds Google Analytics' hosts to the Content-Security-Policy in firebase.json. The deploy workflow
// runs it only when the GA_MEASUREMENT_ID variable is set (docs/DEPLOYMENT.md, "Google Analytics"),
// so a site without analytics keeps the strict policy. Running it twice changes nothing.
//
// Usage: node scripts/analytics-csp.mjs [firebase.json]
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// The hosts Google lists for GA4 with a CSP (developers.google.com/tag-platform/security/guides/csp).
const ADD = {
  "script-src": ["https://*.googletagmanager.com"],
  "img-src": ["https://*.google-analytics.com", "https://*.googletagmanager.com"],
  "connect-src": ["https://*.google-analytics.com", "https://*.analytics.google.com", "https://*.googletagmanager.com"],
};

/** The policy with the hosts added to each directive; throws if a directive is missing. */
export function withAnalytics(csp) {
  const directives = csp.split(";").map((d) => d.trim()).filter(Boolean);
  for (const [name, hosts] of Object.entries(ADD)) {
    const i = directives.findIndex((d) => d.split(/\s+/)[0] === name);
    if (i === -1) throw new Error(`The CSP has no ${name} directive.`);
    const parts = directives[i].split(/\s+/);
    directives[i] = [...parts, ...hosts.filter((h) => !parts.includes(h))].join(" ");
  }
  return directives.join("; ");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2] ?? "firebase.json";
  const config = JSON.parse(readFileSync(file, "utf8"));
  let changed = 0;
  for (const rule of config.hosting.headers) {
    for (const h of rule.headers) {
      if (h.key === "Content-Security-Policy") {
        h.value = withAnalytics(h.value);
        changed++;
      }
    }
  }
  if (changed === 0) throw new Error(`No Content-Security-Policy header in ${file}.`);
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  console.log(`Google Analytics hosts allowed in ${changed} Content-Security-Policy header(s) of ${file}.`);
}
