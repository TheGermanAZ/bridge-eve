/**
 * Offline demo mode. `BRIDGE_MOCK_MODEL=1` swaps the hub, analyst, and verifier models for the
 * deterministic scripts in `lib/demo/responders.ts`, so the studio runs end to end with no AI
 * Gateway credentials. Unset (the default, and always in production), nothing in `lib/demo/` runs.
 */
export const DEMO_FLAG = "BRIDGE_MOCK_MODEL";

export function demoModeEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env[DEMO_FLAG] === "1";
}
