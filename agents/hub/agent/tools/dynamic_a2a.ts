import { Effect, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { defineDynamic, defineTool } from "eve/tools";
import { peerAuthHeaders, sendA2AMessageEffect } from "../../../../lib/a2a-helpers";
import { toEveSchema } from "../../../../lib/effect-schema";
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

const DynamicA2AInput = Schema.Struct({
  message: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8_000)).annotate({
    description: "Everything the peer needs. It never sees this conversation.",
  }),
  contextId: Schema.optionalKey(
    Schema.String.annotate({
      description: "Continue an earlier exchange with this peer: the contextId a previous call returned.",
    }),
  ),
});

const inputSchema = toEveSchema(DynamicA2AInput);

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

/**
 * One delegation as an Effect program: send, then log the hop. Send failures become an
 * `{ ok: false }` result rather than a thrown error; envelope logging is best effort.
 */
function delegateToPeer(peer: PeerTarget, input: typeof DynamicA2AInput.Type, principalId: string) {
  const store = meshStore();
  const record = (fields: Parameters<typeof newEnvelope>[0]) =>
    Effect.tryPromise(() => store.appendEnvelope(newEnvelope(fields))).pipe(Effect.ignore);
  const hop = {
    protocol: "a2a",
    source: "hub",
    target: peer.slug,
    method: "SendMessage",
    principalId,
    forwardedPrincipal: false,
  } as const;

  return sendA2AMessageEffect({
    rpcUrl: peer.rpcUrl,
    origin: process.env.BRIDGE_PUBLIC_ORIGIN,
    text: input.message,
    headers: peerAuthHeaders(peer.slug),
    ...(input.contextId !== undefined && { contextId: input.contextId }),
  }).pipe(
    Effect.tap((result) =>
      record({
        ...hop,
        latencyMs: result.latencyMs,
        status: "ok",
        summary: `${peer.name} answered (${result.state}).`,
        payloadPreview: { tool: peer.toolName, state: result.state, replyChars: result.text.length },
      }),
    ),
    Effect.map((result) => ({
      ok: true as const,
      peer: peer.slug,
      state: result.state,
      reply: result.text,
      contextId: result.contextId,
      taskId: result.taskId,
    })),
    Effect.catch((error) =>
      record({
        ...hop,
        latencyMs: 0,
        status: "error",
        summary: `${peer.name} failed: ${error.message.slice(0, 200)}`,
        payloadPreview: { tool: peer.toolName, error: error._tag },
      }).pipe(Effect.as({ ok: false as const, peer: peer.slug, error: error.message })),
    ),
    Effect.provide(FetchHttpClient.layer),
    Effect.withSpan("bridge.hub.dynamicA2A", { attributes: { peer: peer.slug } }),
  );
}

function toolFor(peer: PeerTarget) {
  const reachability = peer.status === "unreachable" ? " Its last probe failed, so it may be offline." : "";
  return defineTool({
    description:
      `Delegate to the external A2A peer "${peer.name}" (peer slug: ${peer.slug}) with one A2A v1.0 SendMessage. ` +
      `${peer.description} Skills: ${peer.skills || "none advertised"}.${reachability} ` +
      `For anything carrying user data or internal figures, use governed_federation with peerSlug "${peer.slug}" instead.`,
    inputSchema,
    async execute(input, ctx) {
      const principalId = ctx.session.auth.current?.principalId ?? "unknown";
      return Effect.runPromise(delegateToPeer(peer, input, principalId));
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
