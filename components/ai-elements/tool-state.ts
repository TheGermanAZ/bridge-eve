import type { ToolUIPart } from "ai";
import type { EveToolPart } from "eve/react";

export type EveToolState = EveToolPart["state"];
export type AiToolState = ToolUIPart["state"];

const EVE_TO_AI_STATE = {
  streaming: "input-streaming",
  requested: "input-available",
  running: "input-available",
  approval: "approval-requested",
  // A blocked call waits on a person (an interaction relayed from a child or a sign-in).
  blocked: "approval-requested",
  completed: "output-available",
  failed: "output-error",
  rejected: "output-denied",
  cancelled: "output-error",
} as const satisfies Record<EveToolState, AiToolState>;

/**
 * Maps an eve call state onto the AI SDK tool-part state AI Elements' `<Tool>` renders.
 * Pure, so it lives apart from the client components and runs in plain unit tests.
 */
export function mapEveToolState(state: EveToolState): AiToolState {
  return EVE_TO_AI_STATE[state];
}
