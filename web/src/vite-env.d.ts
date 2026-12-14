/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Local development only (web/.env.development.local); never set these for a production build. */
  readonly VITE_ANTHROPIC_API_KEY?: string;
  readonly VITE_OPENAI_API_KEY?: string;
  readonly VITE_GEMINI_API_KEY?: string;
  /** Production builds: the `ai` Cloud Function's URL (see .github/workflows/deploy.yml). Defaults to /api/ai. */
  readonly VITE_AI_PROXY_URL?: string;
  /** Production builds, optional: a Google Analytics 4 measurement ID (G-...); unset, analytics is off. */
  readonly VITE_GA_MEASUREMENT_ID?: string;
}
