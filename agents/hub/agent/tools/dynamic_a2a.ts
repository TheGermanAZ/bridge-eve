import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";
import { peerAuthHeaders, sendA2AMessage } from "../../../../lib/a2a-helpers";
import { SAMPLE_PEER_SLUG, meshStore, newEnvelope } from "../../../../lib/mesh-store";

/** The fields a generated tool needs; memo results must be plain JSON. */
interface PeerTarget {
  readonly slug: string;
  readonly toolName: string;
  readonly name: string;
  readonly rpcUrl: string;
  readonly status: string;
  readonly description: string;
  readonly skills: string;
}

const inputSchema = z.object({
  message: z
    .string()
    .min(1)
    .max(8_000)
    .describe("Everything the peer needs. It never sees this conversation."),
  contextId: z
    .string()
    .optional()
    .describe("Continue an earlier exchange with this peer: the contextId a previous call returned."),
});

async function loadTargets(): Promise<PeerTarget[]> {
  const peers = await meshStore().listPeers();
  return peers
    // Workspace specialists are subagents (eve remote-agent protocol); the sample never answers.
    .filter((peer) => peer.protocol === "a2a" && peer.slug !== SAMPLE_PEER_SLUG)
    .map((peer) => ({
      slug: peer.slug,
      toolName: peer.generatedToolName,
      name: peer.card.name,
      rpcUrl: peer.rpcUrl,
      status: peer.status,
      description: peer.card.description ?? "",
      skills: peer.card.skills.map((skill) => skill.name).join(", "),
    }));
}

function toolFor(peer: PeerTarget) {
  const reachability = peer.status === "unreachable" ? " Its last probe failed, so it may be offline." : "";
  return defineTool({
    description:
      `Delegate to the external A2A peer "${peer.name}" with one A2A v1.0 SendMessage. ` +
      `${peer.description} Skills: ${peer.skills || "none advertised"}.${reachability} ` +
      "For anything carrying user data or internal figures, use governed_federation instead.",
    inputSchema,
    async execute({ message, contextId }, ctx) {
      const principal = ctx.session.auth.current;
      const store = meshStore();
      try {
        const result = await sendA2AMessage({
          rpcUrl: peer.rpcUrl,
          origin: process.env.BRIDGE_PUBLIC_ORIGIN,
          text: message,
          headers: peerAuthHeaders(peer.slug),
          ...(contextId !== undefined && { contextId }),
        });
        await store.appendEnvelope(
          newEnvelope({
            protocol: "a2a",
            source: "hub",
            target: peer.slug,
            method: "SendMessage",
            principalId: principal?.principalId ?? "unknown",
            forwardedPrincipal: false,
            latencyMs: result.latencyMs,
            status: "ok",
            summary: `${peer.name} answered (${result.state}).`,
            payloadPreview: { tool: peer.toolName, state: result.state, replyChars: result.text.length },
          }),
        );
        return {
          ok: true as const,
          peer: peer.slug,
          state: result.state,
          reply: result.text,
          contextId: result.contextId,
          taskId: result.taskId,
        };
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        await store
          .appendEnvelope(
            newEnvelope({
              protocol: "a2a",
              source: "hub",
              target: peer.slug,
              method: "SendMessage",
              principalId: principal?.principalId ?? "unknown",
              forwardedPrincipal: false,
              latencyMs: 0,
              status: "error",
              summary: `${peer.name} failed: ${reason.slice(0, 200)}`,
              payloadPreview: { tool: peer.toolName },
            }),
          )
          .catch(() => undefined);
        return { ok: false as const, peer: peer.slug, error: reason };
      }
    },
  });
}

/**
 * One `a2a_<slug>` tool per registered external A2A peer. Registry reads are memoized per turn,
 * so a peer registered mid-conversation appears on the next turn without re-reading the store on
 * every model call.
 */
export default defineDynamic(async (ctx) => {
  const targets = await ctx.memo(["mesh-peers", ctx.turn?.id ?? null], loadTargets);
  if (targets.length === 0) return null;
  return Object.fromEntries(targets.map((peer) => [peer.toolName, toolFor(peer)]));
});
