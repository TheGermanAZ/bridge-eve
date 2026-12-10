import { Effect, Match } from "effect";
import { call } from "eve/events";
import { defineHook } from "eve/hooks";
import type { ProtocolKind } from "../../../../lib/contracts";
import { BUILT_IN_PEER_SLUGS, meshStore, newEnvelope } from "../../../../lib/mesh-store";
import { parseVerdictLine } from "../../../../lib/verdict";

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
  return Match.value((kind ?? "").toLowerCase()).pipe(
    Match.when((value) => value.includes("mcp"), (): ProtocolKind => "mcp"),
    Match.when((value) => value.includes("a2a"), (): ProtocolKind => "a2a"),
    Match.when((value) => value.includes("acp"), (): ProtocolKind => "acp"),
    Match.when(
      (value) => value === "" || value.includes("eve") || value.includes("http") || value.includes("web"),
      (): ProtocolKind => "web",
    ),
    // Other channels (schedules, custom webhooks) aren't client hops.
    Match.orElse((): ProtocolKind | undefined => undefined),
  );
}

/** The verifier's `Verdict: … (risk …)` line from a subagent output, for the studio's approval callout. */
function verdictOf(name: string, output: unknown): { verdict: string; riskScore: number } | undefined {
  if (name !== "verifier") return undefined;
  if (typeof output === "string") return parseVerdictLine(output);
  try {
    return parseVerdictLine(JSON.stringify(output) ?? "");
  } catch {
    return undefined;
  }
}

function durationMs(startedAt?: string, endedAt?: string): number {
  if (!startedAt || !endedAt) return 0;
  const elapsed = Date.parse(endedAt) - Date.parse(startedAt);
  return Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 0;
}

/** Appends one envelope; failures are logged and swallowed so they never fail the turn. */
function record(fields: Parameters<typeof newEnvelope>[0]): Promise<void> {
  return Effect.runPromise(
    Effect.tryPromise(() => meshStore().appendEnvelope(newEnvelope(fields))).pipe(
      Effect.tapError((error) => Effect.sync(() => console.warn("[envelope-capture] could not record envelope", error.cause))),
      Effect.ignore,
      Effect.withSpan("bridge.hook.recordEnvelope", { attributes: { protocol: fields.protocol, target: fields.target } }),
    ),
  );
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
      const verdict = ok ? verdictOf(observed.name, observed.output) : undefined;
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
          ? verdict
            ? `${observed.name} returned verdict '${verdict.verdict}' (risk ${verdict.riskScore}).`
            : `${observed.name} finished the delegated task.`
          : `${observed.name} call ${event.data.outcome}${event.data.reason ? `: ${event.data.reason}` : ""}.`,
        payloadPreview: {
          tool: observed.name,
          outcome: event.data.outcome,
          ...(observed.taskId !== undefined && { taskId: observed.taskId }),
          ...(verdict !== undefined && { verdict: verdict.verdict, riskScore: verdict.riskScore }),
        },
      });
    },
  },
});
