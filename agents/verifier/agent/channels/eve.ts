import { localDev, vercelOidc } from "eve/channels/auth";
import { eveChannel } from "eve/channels/eve";
import { trustHub } from "../lib/trust-hub";

/**
 * The verifier's eve HTTP API (`/eve/verifier/v1/session`, …), which the hub's
 * `defineWorkspaceAgent` subagent calls. `trustedForwarders` lets the hub forward its caller's
 * identity (`forwardPrincipal: true`); any other forwarder gets 403.
 */
export default eveChannel({
  auth: [vercelOidc(), localDev()],
  trustedForwarders: trustHub,
});
