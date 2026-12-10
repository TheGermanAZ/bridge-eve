import type { EveLanguageModel } from "eve";
import { anthropic } from "eve/models/anthropic";
import { demoModeEnabled } from "./demo/mode";
import { demoModel } from "./demo/models";

/**
 * Which model backend the hub, analyst, and verifier run on. One rule for all three agents:
 *
 * 1. `BRIDGE_MOCK_MODEL=1`: the scripted offline models in `lib/demo/` (`pnpm demo`).
 * 2. `AI_GATEWAY_API_KEY` or `VERCEL_OIDC_TOKEN`: AI Gateway, the default and what deployments use.
 * 3. `ANTHROPIC_API_KEY` alone: Anthropic directly, through eve's `anthropic()` helper.
 * 4. Nothing set: AI Gateway, as before, so a missing credential fails at request time.
 *
 * Compaction and Code Mode follow from this: compaction summarizes with the turn's model (no agent
 * sets `compaction.model`), and Code Mode programs reach the specialists, which pick their own.
 */
export type AgentRole = "hub" | "analyst" | "verifier";
export type ModelBackend = "offline-demo" | "gateway" | "anthropic";

type Env = Readonly<Record<string, string | undefined>>;

/** Native Anthropic model IDs (dashed versions, unlike Gateway's dotted ones). */
export const ANTHROPIC_DEFAULT_MODELS: Readonly<Record<AgentRole, string>> = {
  hub: "claude-opus-5-5",
  analyst: "claude-sonnet-5-5",
  verifier: "claude-sonnet-5-5",
};

/** Per-agent override of the Anthropic model ID, such as `BRIDGE_ANTHROPIC_HUB_MODEL=claude-sonnet-5-5`. */
export function anthropicModelEnv(role: AgentRole): string {
  return `BRIDGE_ANTHROPIC_${role.toUpperCase()}_MODEL`;
}

const set = (value: string | undefined) => value !== undefined && value.trim() !== "";

export function modelBackend(env: Env = process.env): ModelBackend {
  if (demoModeEnabled(env)) return "offline-demo";
  if (set(env.AI_GATEWAY_API_KEY) || set(env.VERCEL_OIDC_TOKEN)) return "gateway";
  if (set(env.ANTHROPIC_API_KEY)) return "anthropic";
  return "gateway";
}

export function anthropicModelId(role: AgentRole, env: Env = process.env): string {
  const override = env[anthropicModelEnv(role)]?.trim();
  return override ? override : ANTHROPIC_DEFAULT_MODELS[role];
}

/**
 * The model for one agent when it doesn't run on AI Gateway: the offline script or a direct
 * Anthropic model. `undefined` means AI Gateway, so each agent keeps its own Gateway choice:
 *
 *   model: directModel("analyst") ?? "anthropic/claude-sonnet-5.5"
 */
export function directModel(role: AgentRole, env: Env = process.env): EveLanguageModel | undefined {
  switch (modelBackend(env)) {
    case "offline-demo":
      return demoModel(role);
    case "anthropic":
      return anthropic(anthropicModelId(role, env));
    case "gateway":
      return undefined;
  }
}
