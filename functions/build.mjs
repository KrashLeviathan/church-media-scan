// Builds the functions into one file, lib/index.js, with esbuild.
//
// A bundle rather than tsc's file-per-module output, because the scan worker (src/scanWorker.ts) runs
// the web app's own scan pipeline (web/src/lib/scan.ts, its prompts, schemas and provider code), so
// background scans make exactly the requests and guides the browser does. esbuild pulls that code, and
// the packages it uses (such as the Anthropic SDK, from the root node_modules), into the bundle.
// firebase-admin and firebase-functions stay outside it: the deploy installs them from this
// package's lockfile, and the Firebase CLI needs to find them there.
//
// Types are checked separately (npm run typecheck, which `build` runs first).
//
//   node build.mjs          build once
//   node build.mjs --watch  rebuild on every change (npm run dev)
import * as esbuild from "esbuild";

const options = {
  entryPoints: ["src/index.ts"],
  outfile: "lib/index.js",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: true,
  external: ["firebase-admin", "firebase-admin/*", "firebase-functions", "firebase-functions/*"],
  // The web code reads Vite's build-time settings; on the server there are none.
  define: { "import.meta.env": "{}" },
  // Some bundled CommonJS packages call require() for Node's own modules, which ESM output lacks.
  banner: { js: "import { createRequire as __cmsCreateRequire } from 'node:module'; const require = __cmsCreateRequire(import.meta.url);" },
  logLevel: "info",
};

if (process.argv.includes("--watch")) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
} else {
  await esbuild.build(options);
}
