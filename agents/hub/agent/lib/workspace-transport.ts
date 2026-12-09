import type { WorkspaceAgentTransport } from "eve/experimental/workspace";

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
 */
export function localWorkspaceTransport(name: string): WorkspaceAgentTransport | undefined {
  if (process.env.VERCEL) return undefined; // use eve's built-in transport (Vercel OIDC)
  const override = `BRIDGE_${name.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_URL`;
  return {
    url: () =>
      process.env[override] ??
      `${(process.env.BRIDGE_PUBLIC_ORIGIN ?? "http://127.0.0.1:3000").replace(/\/+$/, "")}/eve/${name}`,
  };
}
