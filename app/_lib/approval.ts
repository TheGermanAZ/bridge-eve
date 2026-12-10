import { DENY_OPTION_ID } from "eve/events";
import type { Interaction } from "eve/react";

/**
 * Whether an interaction asks a person to approve or refuse something: eve's built-in tool
 * approvals (`kind: "approval"`), and `ctx.ask` questions shown as a confirmation, such as
 * governed_federation's "Delegate / Keep in workspace" (`kind: "question"`, `display: "confirmation"`).
 */
export function isApprovalRequest(request: Pick<Interaction["request"], "kind" | "display">): boolean {
  return request.kind === "approval" || request.display === "confirmation";
}

/**
 * Whether a settled approval said yes. eve settles every answered ask as `accepted`, including
 * "Keep in workspace": the decision is the chosen option, not the outcome. An option styled
 * `danger`, or eve's `deny` id, is a refusal. `declined` and every other outcome are not approvals.
 */
export function approvalGranted(interaction: Pick<Interaction, "outcome" | "answer" | "request">): boolean {
  if (interaction.outcome !== "accepted") return false;
  const optionId = interaction.answer?.optionId;
  if (optionId === undefined) return true;
  if (optionId === DENY_OPTION_ID) return false;
  const option = interaction.request.options?.find((entry) => entry.id === optionId);
  return option?.style !== "danger";
}
