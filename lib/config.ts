import { ConfigProvider, Effect } from "effect";

/**
 * Runs `effect` with a `ConfigProvider` built from the environment as it is right now.
 *
 * Effect's default provider reads `process.env` once, on the first lookup in the process, and
 * reuses that snapshot. Mesh code reads settings per call (tests stub variables, `eve dev`
 * restarts peers), so it takes a fresh snapshot each time instead. No `node:*` imports: outside
 * Node the environment is simply empty.
 */
export function withCurrentEnv<A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> {
  return Effect.suspend(() =>
    effect.pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnv({ env: currentEnv() }),
      ),
    ),
  );
}

function currentEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(globalThis.process?.env ?? {})) {
    if (value !== undefined) env[key] = value;
  }
  return env;
}
