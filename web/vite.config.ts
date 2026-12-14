/// <reference types="vitest/config" />
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/**
 * Preloads the Latin cuts of the two web fonts. Fontsource uses `font-display: swap`, so without this
 * a page can draw its first frame in the fallback font, and the header's text (the brand, the page
 * links, "Menu") changes width a moment later when the real font arrives.
 */
function preloadFonts(): Plugin {
  return {
    name: "preload-fonts",
    apply: "build",
    transformIndexHtml(_html, ctx) {
      const fonts = Object.keys(ctx.bundle ?? {}).filter((f) => /\/(inter|fraunces)-latin-wght-normal-[\w-]+\.woff2$/.test(f));
      return fonts.map((f) => ({
        tag: "link",
        attrs: { rel: "preload", href: `/${f}`, as: "font", type: "font/woff2", crossorigin: "" },
        injectTo: "head-prepend" as const,
      }));
    },
  };
}

export default defineConfig({
  plugins: [react(), preloadFonts()],
  build: {
    outDir: "dist",
    sourcemap: false,
    // Keep everything in external files so the strict CSP (no 'unsafe-inline') holds.
    assetsInlineLimit: 0,
  },
  server: {
    port: 5173,
    // In dev, forward API calls to the Functions emulator (mirrors the Hosting rewrite in firebase.json).
    // Longest prefix first: the first matching entry wins.
    proxy: {
      "/api/lookup": {
        target: "http://127.0.0.1:5001",
        rewrite: (path) => path.replace(/^\/api\/lookup/, "/demo-church-media-scan/us-central1/lookup"),
      },
      "/api/ai": {
        target: "http://127.0.0.1:5001",
        rewrite: (path) => path.replace(/^\/api\/ai/, "/demo-church-media-scan/us-central1/ai"),
      },
      "/api": {
        target: "http://127.0.0.1:5001",
        rewrite: (path) => path.replace(/^\/api/, "/demo-church-media-scan/us-central1/api"),
      },
    },
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
