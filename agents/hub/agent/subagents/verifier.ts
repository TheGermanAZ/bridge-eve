import { defineWorkspaceAgent } from "eve/experimental/workspace";
import { localWorkspaceTransport } from "../lib/workspace-transport";

const transport = localWorkspaceTransport("verifier");

/**
 * The `verifier` workspace member as the hub's `verifier` subagent, with the caller's identity
 * forwarded (the verifier's `trustedForwarders` admits the hub). See `analyst.ts` and
 * `lib/workspace-transport.ts` for transport selection.
 */
export default defineWorkspaceAgent({
  name: "verifier",
  forwardPrincipal: true,
  ...(transport !== undefined && { transport }),
});
