import { defineWorkspaceAgent } from "eve/experimental/workspace";
import { localWorkspaceTransport } from "../lib/workspace-transport";

const transport = localWorkspaceTransport("analyst");

/**
 * The `analyst` workspace member as the hub's `analyst` subagent. The description comes from the
 * peer's own `defineAgent`.
 *
 * Transport: on Vercel (and `vercel dev`), eve's built-in workspace transport with the hub's
 * Vercel OIDC token. Elsewhere, an explicit local transport; see `lib/workspace-transport.ts`.
 *
 * `forwardPrincipal`: the analyst acts as the hub's caller, not as the hub. The analyst's eve
 * channel accepts that only because its `trustedForwarders` trusts the hub.
 */
export default defineWorkspaceAgent({
  name: "analyst",
  forwardPrincipal: true,
  ...(transport !== undefined && { transport }),
});
