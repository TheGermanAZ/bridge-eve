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

/**
 * The envelope that settled a held hand-off: the first non-held envelope on the same route at or
 * after the hold. `newestFirst` is the envelope log's order, so the settling envelope is the last
 * match, not the first; taking the first would give every earlier hold the latest decision.
 */
export function holdOutcome<E extends { source: string; target: string; timestamp: string; status: string }>(
  hold: E,
  newestFirst: readonly E[],
): E | undefined {
  const heldAt = Date.parse(hold.timestamp);
  return newestFirst.findLast(
    (x) =>
      x.source === hold.source &&
      x.target === hold.target &&
      Date.parse(x.timestamp) >= heldAt &&
      x.status !== "awaiting_approval",
  );
}

/**
 * The decision a settling envelope records. governed_federation writes `payloadPreview.approval`
 * only when nothing was sent ("denied", or eve's ask status, such as "cancelled" when a new
 * message withdrew the ask). Without it the hand-off was approved, even if the send then failed.
 */
export function holdDecision(outcome: { payloadPreview?: Readonly<Record<string, unknown>> }): string {
  const refusal = outcome.payloadPreview?.approval;
  return typeof refusal === "string" && refusal !== "" ? refusal : "approved";
}
