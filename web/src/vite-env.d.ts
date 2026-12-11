/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Local development only (web/.env.development.local); never set these for a production build. */
  readonly VITE_ANTHROPIC_API_KEY?: string;
  readonly VITE_OPENAI_API_KEY?: string;
  readonly VITE_GEMINI_API_KEY?: string;
}
