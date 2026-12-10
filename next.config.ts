import type { NextConfig } from "next";
import { withEve } from "eve/next";

// `pnpm demo` (BRIDGE_MOCK_MODEL=1) leaves the repo's AGENTS.md alone: no generated agent rules.
const demo = process.env.BRIDGE_MOCK_MODEL === "1";

const nextConfig: NextConfig = demo ? { agentRules: false, experimental: { agentUpgrade: false } } : {};

export default withEve(nextConfig);
