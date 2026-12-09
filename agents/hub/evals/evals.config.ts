import { defineEvalConfig } from "eve/evals";

/**
 * Hub eval defaults. Every eval in bridge.eval.ts is deterministic and runs offline:
 *
 *   pnpm exec eve eval --agent hub                 # local server, no model keys needed
 *   pnpm exec eve eval --agent hub --tag offline   # only the deterministic set
 *   BRIDGE_EVE_LIVE_EVALS=1 pnpm exec eve eval --agent hub --tag live   # also drive real hub turns
 *
 * No judge or reporter is configured, so nothing here reaches a model provider or Braintrust.
 */
export default defineEvalConfig({
  timeoutMs: 120_000,
  maxConcurrency: 4,
});
