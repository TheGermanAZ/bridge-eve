import type { SessionAuthContext } from "eve/context";
import type { TrustedForwarders } from "eve/channels/eve";

/**
 * Who may forward an end user's identity to this workspace specialist: the bridge-eve hub.
 *
 * - On Vercel, workspace members share one project, so the hub calls with a same-project Vercel
 *   OIDC token and arrives as the deployment's `runtime` principal. Set `BRIDGE_HUB_OIDC_SUBJECT`
 *   (`owner:<team>:project:<name>:environment:<env>`) to pin the exact subject.
 * - On a local dev server, `localDev()` admits loopback callers as `local-dev`; it never matches
 *   in production.
 *
 * The forwarded identity itself must be an end user, never a service or runtime principal, so the
 * hub can't be used to escalate another caller's privileges.
 */
const FORWARDABLE_PRINCIPALS = new Set(["user", "local-dev", "anonymous"]);

function isHub(forwarder: SessionAuthContext): boolean {
  if (forwarder.authenticator === "local-dev" && forwarder.principalType === "local-dev") return true;
  if (forwarder.principalType !== "runtime") return false;
  const pinned = process.env.BRIDGE_HUB_OIDC_SUBJECT;
  return pinned === undefined || pinned === "" || forwarder.subject === pinned;
}

export const trustHub: TrustedForwarders = (forwarder, assertion) => {
  if (!isHub(forwarder)) return false;
  const claimed = assertion.principal;
  if (claimed === undefined) return true; // session lineage and trace context only
  return (
    FORWARDABLE_PRINCIPALS.has(claimed.current.principalType) &&
    FORWARDABLE_PRINCIPALS.has(claimed.initiator.principalType)
  );
};
