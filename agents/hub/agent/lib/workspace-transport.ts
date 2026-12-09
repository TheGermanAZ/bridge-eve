import { Config, Effect, Option } from "effect";
import type { WorkspaceAgentTransport } from "eve/experimental/workspace";
import { withCurrentEnv } from "../../../../lib/config";

/**
 * Transport for a workspace peer when eve's built-in one isn't available.
 *
 * eve's default workspace transport works only where `VERCEL` is set (Vercel deployments and
 * `vercel dev`); anywhere else, such as `eve dev` or `next dev`, the hub fails at startup with
 * "No default workspace-agent transport is available". Off Vercel this returns an explicit,
 * credential-less transport: the peer's `localDev()` auth admits loopback callers, and its
 * `trustedForwarders` trusts the resulting `local-dev` forwarder.
 *
 * URL: `BRIDGE_<NAME>_URL` when set (for a peer run separately, such as
 * `PORT=2001 pnpm dev:analyst` -> `http://127.0.0.1:2001`), else the peer's mount on the Next.js
 * dev server (`BRIDGE_PUBLIC_ORIGIN`, default `http://127.0.0.1:3000`, + `/eve/<name>`).
 *
 * Settings are read through Effect `Config` from the current environment (see `withCurrentEnv`);
 * empty values count as unset.
 */

const DEFAULT_ORIGIN = "http://127.0.0.1:3000";

/** A string setting, `None` when unset or blank. */
function optionalSetting(name: string): Config.Config<Option.Option<string>> {
  return Config.option(Config.String(name)).pipe(Config.map(Option.filter((value) => value.trim() !== "")));
}

/** True on Vercel deployments and `vercel dev`, where eve's built-in transport applies. */
const onVercel: Effect.Effect<boolean> = Effect.gen(function* () {
  return Option.isSome(yield* optionalSetting("VERCEL"));
}).pipe(withCurrentEnv, Effect.orElseSucceed(() => false));

/** The URL eve's workspace client should call for `name`. */
export function workspacePeerUrl(name: string): Effect.Effect<string> {
  const override = `BRIDGE_${name.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_URL`;
  return Effect.gen(function* () {
    const explicit = yield* optionalSetting(override);
    if (Option.isSome(explicit)) return explicit.value;
    const origin = Option.getOrElse(yield* optionalSetting("BRIDGE_PUBLIC_ORIGIN"), () => DEFAULT_ORIGIN);
    return `${origin.replace(/\/+$/, "")}/eve/${name}`;
  }).pipe(withCurrentEnv, Effect.orElseSucceed(() => `${DEFAULT_ORIGIN}/eve/${name}`));
}

export function localWorkspaceTransport(name: string): WorkspaceAgentTransport | undefined {
  if (Effect.runSync(onVercel)) return undefined; // use eve's built-in transport (Vercel OIDC)
  // Resolved per call, so a changed environment (tests, `eve dev` restarts) is picked up.
  return { url: () => Effect.runSync(workspacePeerUrl(name)) };
}
