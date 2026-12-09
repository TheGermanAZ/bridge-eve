import { localDev, vercelOidc } from "eve/channels/auth";
import { eveChannel, type EveAuthFn } from "eve/channels/eve";
import { demoAuth } from "../lib/demo-auth";

function localDevForEvals(): EveAuthFn {
  const local = localDev();
  return async (request) => {
    const caller = await local(request);
    return caller ? { ...caller, allowToolStubs: true, allowAgentInfo: true } : null;
  };
}

/**
 * The hub's HTTP API (`/eve/hub/v1/session`, …) for the web dashboard and SDK clients.
 *
 * - `vercelOidc()`: the deployment itself, teammates' CLI tokens, and same-project services.
 * - `localDevForEvals()` / `localDev()`: any loopback caller under `eve dev` / `eve eval`; rejects in production.
 * - `demoAuth`: `Bearer $BRIDGE_DEMO_TOKEN` for demo browser and API callers, when configured.
 */
export default eveChannel({
  auth: [vercelOidc(), localDevForEvals(), localDev(), demoAuth],
  // Sessions serve only their members (creator, forwarded principal, runtime). Additionally admit
  // same-project `service` principals, such as the Next.js server proxying approvals for the
  // dashboard. Demo users never get into each other's sessions.
  sessionAccess: (caller) => caller.principalType === "service" && caller.authenticator !== "bridge-demo",
});
