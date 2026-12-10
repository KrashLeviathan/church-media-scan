/// <reference types="vitest/config" />
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist",
    sourcemap: false,
    // Keep everything in external files so the strict CSP (no 'unsafe-inline') holds.
    assetsInlineLimit: 0,
  },
  server: {
    port: 5173,
    // In dev, forward API calls to the Functions emulator (mirrors the Hosting rewrite in firebase.json).
    proxy: {
      "/api/lookup": {
        target: "http://127.0.0.1:5001",
        rewrite: (path) => path.replace(/^\/api\/lookup/, "/demo-church-media-scan/us-central1/lookup"),
      },
    },
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
