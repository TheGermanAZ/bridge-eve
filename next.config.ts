import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";
import { withEve } from "eve/next";

// `pnpm demo` and `pnpm live` (scripts/demo.ts) leave the repo's AGENTS.md alone: no generated agent rules.
const studioScript = process.env.BRIDGE_MOCK_MODEL === "1" || process.env.BRIDGE_STUDIO_SCRIPT === "1";

const nextConfig: NextConfig = studioScript ? { agentRules: false, experimental: { agentUpgrade: false } } : {};

type RewritesOption = NonNullable<NextConfig["rewrites"]>;
type Rewrites = Awaited<ReturnType<Extract<RewritesOption, () => unknown>>>;

const AGENT_CARD = "/.well-known/agent-card.json";

/**
 * withEve forwards only `/eve/<agent>/v1/*`, so the hub's A2A Agent Card (served at the hub
 * service's own `/.well-known/agent-card.json`) 404s on the app origin. Under `next dev`, route
 * the spec path to the hub's dev server too, next to withEve's own rewrite for the hub. Deployed
 * builds are left as they are; see the README's "Agent Card path on Vercel".
 */
function withHubAgentCard(rewrites: Rewrites): Rewrites {
  if (Array.isArray(rewrites)) return rewrites;
  const hub = rewrites.beforeFiles?.find((rule) => rule.source.startsWith("/eve/hub/v1/"));
  const destination = hub?.destination.replace(/\/eve\/v1\/:path\+$/, AGENT_CARD);
  if (!destination || destination === hub?.destination || !/^https?:\/\//.test(destination)) return rewrites;
  return { ...rewrites, beforeFiles: [...(rewrites.beforeFiles ?? []), { source: AGENT_CARD, destination }] };
}

const eveConfig = withEve(nextConfig);

export default async function config(phase: string, context: { defaultConfig: NextConfig }): Promise<NextConfig> {
  const resolved = await eveConfig(phase, context);
  const rewrites = resolved.rewrites;
  if (phase !== PHASE_DEVELOPMENT_SERVER || typeof rewrites !== "function") return resolved;
  return { ...resolved, rewrites: async () => withHubAgentCard(await rewrites()) };
}
