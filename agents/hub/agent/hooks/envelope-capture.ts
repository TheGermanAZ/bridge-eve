import { call } from "eve/events";
import { defineHook } from "eve/hooks";
import type { ProtocolKind } from "../../../../lib/contracts";
import { BUILT_IN_PEER_SLUGS, meshStore, newEnvelope } from "../../../../lib/mesh-store";

/**
 * Logs the hub's cross-agent and cross-protocol hops into the mesh store, so the dashboard's
 * topology and envelope feed reflect real traffic:
 *
 * - `turn.started`: an inbound hop from a client (web, MCP, A2A, ACP) to the hub.
 * - `call.settled` for a workspace subagent: a hub → analyst/verifier hop over eve's
 *   remote-agent protocol, with the caller's identity forwarded.
 *
 * `a2a_<peer>` tools and `governed_federation` log their own envelopes, with A2A details this
 * hook can't see. Logging is best effort: a store failure never fails the turn.
 */

const WORKSPACE_PEERS = new Set<string>(BUILT_IN_PEER_SLUGS);

/** Maps the session's channel kind to the protocol the caller used. */
function inboundProtocol(kind: string | undefined): ProtocolKind | undefined {
  const value = (kind ?? "").toLowerCase();
  if (value.includes("mcp")) return "mcp";
  if (value.includes("a2a")) return "a2a";
  if (value.includes("acp")) return "acp";
  if (value === "" || value.includes("eve") || value.includes("http") || value.includes("web")) return "web";
  return undefined; // other channels (schedules, custom webhooks) aren't client hops
}

function durationMs(startedAt?: string, endedAt?: string): number {
  if (!startedAt || !endedAt) return 0;
  const elapsed = Date.parse(endedAt) - Date.parse(startedAt);
  return Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 0;
}

async function record(fields: Parameters<typeof newEnvelope>[0]): Promise<void> {
  try {
    await meshStore().appendEnvelope(newEnvelope(fields));
  } catch (error) {
    console.warn("[envelope-capture] could not record envelope", error);
  }
}

export default defineHook({
  events: {
    async "turn.started"(_event, ctx) {
      if (ctx.session.parent !== undefined) return; // delegated sessions are logged by their parent
      const protocol = inboundProtocol(ctx.channel.kind);
      if (protocol === undefined) return;
      const principal = ctx.session.auth.current;
      await record({
        protocol,
        source: `${protocol}-client`,
        target: "hub",
        method: protocol === "a2a" ? "SendMessage" : protocol === "mcp" ? "agent_start" : "session turn",
        principalId: principal?.principalId ?? "anonymous",
        forwardedPrincipal: principal?.attributes["eve:forwarded-by"] !== undefined,
        latencyMs: 0,
        status: "ok",
        summary: `New ${protocol.toUpperCase()} turn on the hub.`,
        payloadPreview: { channel: ctx.channel.kind ?? "eve", sessionId: ctx.session.id },
      });
    },

    async "call.settled"(event, ctx) {
      const observed = call(ctx.view, event.data.callId);
      if (observed === undefined || observed.kind !== "agent" || !WORKSPACE_PEERS.has(observed.name)) return;
      const principal = ctx.session.auth.current;
      const ok = event.data.outcome === "completed";
      await record({
        protocol: "remote-eve",
        source: "hub",
        target: observed.name,
        method: `subagent ${observed.name}`,
        principalId: principal?.principalId ?? "anonymous",
        forwardedPrincipal: true,
        latencyMs: durationMs(observed.startedAt, observed.endedAt),
        status: ok ? "ok" : "error",
        summary: ok
          ? `${observed.name} finished the delegated task.`
          : `${observed.name} call ${event.data.outcome}${event.data.reason ? `: ${event.data.reason}` : ""}.`,
        payloadPreview: {
          tool: observed.name,
          outcome: event.data.outcome,
          ...(observed.taskId !== undefined && { taskId: observed.taskId }),
        },
      });
    },
  },
});
