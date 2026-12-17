import type { Session } from "./account";
import { idToken } from "./account";
import { createManagedClient, MANAGED_KEY_PLACEHOLDER, type ManagedClient } from "./managed";
import { byoRouting } from "./routing";
import type { AiSettings } from "./scan";
import { modelFor, reviewModelFor, type Prefs } from "./settings";

/**
 * What the AI calls of one run need: the settings for the provider code, and in included-AI mode, a
 * fresh proxy client, so its errors (and follow-ups left) are that run's own.
 */
export interface AiRun {
  settings: AiSettings;
  /** The included AI's proxy client; null with the person's own key. */
  client: ManagedClient | null;
  via: "included" | "own";
}

/** Whether there's an AI to run: the included AI (signed in with access, and chosen), or a key of the person's own. */
export const canRunAi = (included: Session["managed"] | null, apiKey: string) => !!included || !!apiKey.trim();

/**
 * Sets up one run: with the included AI when `included` is given (signed in with access and it's
 * chosen), else with the person's own key (check canRunAi first).
 */
export function startAiRun(included: NonNullable<Session["managed"]> | null, prefs: Prefs, apiKey: string): AiRun {
  if (included) {
    const client = createManagedClient(included.provider, idToken);
    return {
      settings: {
        provider: included.provider,
        routing: included.routing,
        apiKey: MANAGED_KEY_PLACEHOLDER,
        fetch: client.fetch,
        tagRequests: true,
        canFallBack: () => client.canFallBack(),
      },
      client,
      via: "included",
    };
  }
  return {
    settings: { provider: prefs.provider, routing: byoRouting(prefs.provider, modelFor(prefs, prefs.provider), reviewModelFor(prefs, prefs.provider)), apiKey },
    client: null,
    via: "own",
  };
}
