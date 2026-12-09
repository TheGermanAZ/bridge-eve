import { defineWorkflowTool } from "eve/tools";
import { z } from "zod";
import type { ProtocolEnvelope } from "../../../../lib/contracts";

interface GovernedPeer {
  readonly slug: string;
  readonly name: string;
  readonly rpcUrl: string;
  readonly protocol: string;
  readonly status: string;
  readonly isSample: boolean;
}

type DelegationOutcome =
  | { readonly ok: true; readonly state: string; readonly reply: string; readonly contextId?: string }
  | { readonly ok: false; readonly error: string };

export default defineWorkflowTool({
  description:
    "Delegate a task to an external A2A peer only after a person approves the hand-off. Use it whenever the message carries user data, internal figures, or anything the verifier flagged for review.",
  inputSchema: z.object({
    peerSlug: z.string().min(1).describe("The registered peer's slug, such as acme-research."),
    message: z.string().min(1).max(8_000).describe("Everything the peer needs; it never sees this conversation."),
    justification: z.string().min(1).max(500).describe("Why this must leave the workspace, shown to the approver."),
  }),
  async execute({ peerSlug, message, justification }, ctx) {
    "use workflow";
    const principalId = ctx.session.auth.current?.principalId ?? "unknown";

    const peer = await loadPeer(peerSlug);
    if (peer === null) return { delegated: false, reason: `No peer is registered as "${peerSlug}".` };
    if (peer.protocol !== "a2a") {
      return { delegated: false, reason: `"${peerSlug}" is a workspace specialist; call it directly as a subagent.` };
    }
    if (peer.isSample) {
      return { delegated: false, reason: "The sample peer is a placeholder card and never answers." };
    }

    await recordEnvelope({
      protocol: "a2a",
      source: "hub",
      target: peer.slug,
      method: "SendMessage",
      principalId,
      forwardedPrincipal: false,
      latencyMs: 0,
      status: "awaiting_approval",
      summary: `Waiting for approval to delegate to ${peer.name}.`,
      payloadPreview: { tool: "governed_federation", messageChars: message.length },
    });

    const answer = await ctx.ask({
      title: "Approve external delegation",
      prompt:
        `Send this task to the external A2A peer **${peer.name}** (${peer.rpcUrl})?\n\n` +
        `Why: ${justification}\n\nMessage (${message.length} chars):\n\n${message.slice(0, 1_500)}`,
      display: "confirmation",
      options: [
        { id: "approve", label: "Delegate", style: "primary" },
        { id: "deny", label: "Keep in workspace", style: "danger" },
      ],
    });

    if (answer.status !== "answered" || answer.optionId !== "approve") {
      const reason = answer.status === "answered" ? "denied" : answer.status;
      await recordEnvelope({
        protocol: "a2a",
        source: "hub",
        target: peer.slug,
        method: "SendMessage",
        principalId,
        forwardedPrincipal: false,
        latencyMs: 0,
        status: "error",
        summary: `Delegation to ${peer.name} not sent: ${reason}.`,
        payloadPreview: { tool: "governed_federation", approval: reason },
      });
      return { delegated: false, reason: `Approval ${reason}; nothing left the workspace.` };
    }

    const outcome = await delegate(peer, message, principalId);
    return outcome.ok
      ? { delegated: true, peer: peer.slug, state: outcome.state, reply: outcome.reply, contextId: outcome.contextId }
      : { delegated: false, peer: peer.slug, reason: outcome.error };
  },
});

async function loadPeer(slug: string): Promise<GovernedPeer | null> {
  "use step";
  const { SAMPLE_PEER_SLUG, meshStore } = await import("../../../../lib/mesh-store");
  const peer = (await meshStore().listPeers()).find((entry) => entry.slug === slug);
  return peer === undefined
    ? null
    : {
        slug: peer.slug,
        name: peer.card.name,
        rpcUrl: peer.rpcUrl,
        protocol: peer.protocol,
        status: peer.status,
        isSample: peer.slug === SAMPLE_PEER_SLUG,
      };
}

async function recordEnvelope(fields: Omit<ProtocolEnvelope, "envelopeId" | "timestamp">): Promise<void> {
  "use step";
  const { meshStore, newEnvelope } = await import("../../../../lib/mesh-store");
  await meshStore().appendEnvelope(newEnvelope(fields));
}

async function delegate(peer: GovernedPeer, message: string, principalId: string): Promise<DelegationOutcome> {
  "use step";
  const [{ peerAuthHeaders, sendA2AMessage }, { meshStore, newEnvelope }] = await Promise.all([
    import("../../../../lib/a2a-helpers"),
    import("../../../../lib/mesh-store"),
  ]);
  const store = meshStore();
  // Nothing in this step throws after the send: a thrown error retries the step, which could
  // deliver the approved message twice. Failures come back as values, and logging is best effort.
  let outcome: DelegationOutcome;
  let latencyMs = 0;
  try {
    const result = await sendA2AMessage({
      rpcUrl: peer.rpcUrl,
      origin: process.env.BRIDGE_PUBLIC_ORIGIN,
      text: message,
      headers: peerAuthHeaders(peer.slug),
    });
    latencyMs = result.latencyMs;
    outcome = {
      ok: true,
      state: result.state,
      reply: result.text,
      ...(result.contextId !== undefined && { contextId: result.contextId }),
    };
  } catch (error) {
    outcome = { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  await store
    .appendEnvelope(
      newEnvelope({
        protocol: "a2a",
        source: "hub",
        target: peer.slug,
        method: "SendMessage",
        principalId,
        forwardedPrincipal: false,
        latencyMs,
        status: outcome.ok ? "ok" : "error",
        summary: outcome.ok
          ? `Approved delegation: ${peer.name} answered (${outcome.state}).`
          : `Approved delegation to ${peer.name} failed: ${outcome.error.slice(0, 200)}`,
        payloadPreview: outcome.ok
          ? { tool: "governed_federation", state: outcome.state, replyChars: outcome.reply.length }
          : { tool: "governed_federation" },
      }),
    )
    .catch(() => undefined);
  return outcome;
}
