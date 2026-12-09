/**
 * Shared helpers for the hub evals. Not an eval (the file name doesn't end in `.eval.ts`).
 *
 * Everything here is deterministic: it reads the eval target over HTTP, or it drives
 * `mockModel` in-process against the real `lib/a2a-helpers` code with an in-memory A2A
 * transport. No model provider, AI Gateway key, or network peer is needed.
 */
import { generateText, jsonSchema, stepCountIs, tool, type ToolSet } from "ai";
import { mockModel, type EveEvalContext, type MockModelRequest, type MockModelResponse } from "eve/evals";
import {
  buildDynamicToolName,
  parseAgentCard,
  sendA2AMessage,
  slugifyPeerName,
} from "../../../lib/a2a-helpers";
import type { A2AAgentCard, ProtocolEnvelope } from "../../../lib/contracts";

// ---------------------------------------------------------------------------------------------------------------
// Target introspection
// ---------------------------------------------------------------------------------------------------------------

/** The subset of `GET /eve/v1/info` (v5) the evals read. */
export interface HubInfo {
  readonly agent: { readonly name: string; readonly model: unknown };
  readonly channels: { readonly routes: readonly { readonly urlPath: string; readonly method: string }[] };
  readonly tools: {
    readonly static: readonly { readonly name: string; readonly requiresApproval: boolean }[];
    readonly dynamic: readonly { readonly slug: string; readonly logicalPath: string }[];
  };
  readonly subagents: { readonly local: readonly { readonly name: string }[] };
  readonly remoteAgents: { readonly entries: readonly { readonly name: string; readonly url?: string }[] };
  readonly hooks: readonly { readonly logicalPath: string }[];
  readonly instrumentation?: { readonly logicalPath: string };
}

export async function readHubInfo(t: EveEvalContext): Promise<HubInfo> {
  const response = await t.target.fetch("/eve/v1/info", { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`GET /eve/v1/info answered ${response.status}`);
  return (await response.json()) as HubInfo;
}

export function routePaths(info: HubInfo): string[] {
  return [...new Set(info.channels.routes.map((route) => route.urlPath))];
}

/** First declared route matching `pattern`, else `fallback` (the documented default path). */
export function findRoute(info: HubInfo, pattern: RegExp, fallback: string): string {
  return routePaths(info).find((path) => pattern.test(path)) ?? fallback;
}

/** Names of every agent the hub can delegate to: local subagents plus workspace/remote peers. */
export function delegateNames(info: HubInfo): string[] {
  return [...info.subagents.local.map((entry) => entry.name), ...info.remoteAgents.entries.map((entry) => entry.name)];
}

/** True when the hub's model is a `mockModel` fixture, so full agent turns can run offline. */
export function hubModelIsMocked(info: HubInfo): boolean {
  return /eve-mock|bridge-eve-fixtures/.test(JSON.stringify(info.agent.model ?? {}));
}

/** Reads one JSON-RPC message from a JSON or SSE (Streamable HTTP) response. */
export async function readJsonRpc(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  if ((response.headers.get("content-type") ?? "").includes("text/event-stream")) {
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const message = JSON.parse(line.slice(5).trim()) as Record<string, unknown>;
      if (message.jsonrpc === "2.0") return message;
    }
    throw new Error("SSE response carried no JSON-RPC message");
  }
  return JSON.parse(text) as Record<string, unknown>;
}

// ---------------------------------------------------------------------------------------------------------------
// Offline federation simulation
// ---------------------------------------------------------------------------------------------------------------

/** An external A2A v1.0 peer the hub has never seen before, as its Agent Card would arrive. */
export const EXTERNAL_PEER_CARD = {
  name: "Northwind FX Risk Desk",
  description: "Prices currency exposure for cross-border deals.",
  version: "1.4.0",
  supportedInterfaces: [
    { url: "https://fx.northwind.example/eve/v1/a2a", protocolBinding: "JSONRPC", protocolVersion: "1.0" },
  ],
  capabilities: { streaming: true, pushNotifications: false },
  skills: [{ id: "fx-exposure", name: "FX exposure", description: "Hedge ratio and VaR for a currency pair" }],
} as const;

export type ApprovalDecision = "approve" | "deny";

export interface FederationTrace {
  readonly card: A2AAgentCard;
  readonly peerToolName: string;
  /** Tool names offered to the model, as the hub would list them. */
  readonly offeredTools: readonly string[];
  /** Tool names the model called, grouped per step: parallel calls share a step. */
  readonly steps: readonly (readonly string[])[];
  /** Side effects in the order they happened. */
  readonly events: readonly string[];
  readonly envelopes: readonly ProtocolEnvelope[];
  /** The A2A JSON-RPC bodies that left the hub. */
  readonly wire: readonly Record<string, unknown>[];
  readonly reply: string;
}

const PRINCIPAL = "user:eval-operator";

/**
 * Runs the hub's federation plan with a scripted `mockModel`:
 *
 *   analyst ∥ verifier  →  governed_federation (ctx.ask; SendMessage only if approved)  →  merged reply
 *
 * The peer's `a2a_<slug>` tool is synthesized from a raw Agent Card the same way the hub's
 * `defineDynamic` resolver does (parseAgentCard → slugifyPeerName → buildDynamicToolName), and the
 * planner discovers the peer from that tool. An approved hand-off sends a real A2A v1.0
 * `SendMessage` body through `sendA2AMessage` into an in-memory transport.
 */
export async function simulateFederation(decision: ApprovalDecision): Promise<FederationTrace> {
  const card = parseAgentCard(EXTERNAL_PEER_CARD, "https://fx.northwind.example/eve/v1/a2a");
  const slug = slugifyPeerName(card.name);
  const peerToolName = buildDynamicToolName(slug);
  const events: string[] = [];
  const envelopes: ProtocolEnvelope[] = [];
  const wire: Record<string, unknown>[] = [];
  let clock = Date.UTC(2026, 11, 8, 12, 0, 0);
  const now = () => new Date((clock += 1000)).toISOString();

  const transport = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { id: string; params: { message: { parts: { text: string }[] } } };
    wire.push(body as unknown as Record<string, unknown>);
    const asked = body.params.message.parts[0]?.text ?? "";
    return Response.json({
      jsonrpc: "2.0",
      id: body.id,
      result: {
        task: {
          id: "task-fx-1",
          contextId: "ctx-fx-1",
          status: { state: "TASK_STATE_COMPLETED" },
          artifacts: [{ parts: [{ text: `FX desk: hedge 60% of EUR exposure (re: ${asked.slice(0, 40)})` }] }],
        },
      },
    });
  }) as typeof fetch;

  const messageInput = jsonSchema<{ message: string }>({
    type: "object",
    properties: { message: { type: "string" } },
    required: ["message"],
  });

  const tools: ToolSet = {
    analyst: tool({
      description: "Workspace specialist: quantitative analysis in a Python/JS sandbox.",
      inputSchema: messageInput,
      execute: async () => {
        events.push("analyst");
        return { revenueAtRiskUsd: 1_250_000, currency: "EUR", confidence: 0.82 };
      },
    }),
    verifier: tool({
      description: "Workspace specialist: policy and compliance verdicts.",
      inputSchema: messageInput,
      execute: async () => {
        events.push("verifier");
        return { verdict: "needs-external-review", risk: "medium", policies: ["cross-border-data"] };
      },
    }),
    governed_federation: tool({
      // Mirrors agents/hub/agent/tools/governed_federation.ts: envelope, ctx.ask, then send or refuse.
      description: "Delegate a task to an external A2A peer only after a person approves the hand-off.",
      inputSchema: jsonSchema<{ peerSlug: string; message: string; justification: string }>({
        type: "object",
        properties: { peerSlug: { type: "string" }, message: { type: "string" }, justification: { type: "string" } },
        required: ["peerSlug", "message", "justification"],
      }),
      execute: async ({ peerSlug, message }) => {
        record({ target: peerSlug, status: "awaiting_approval", latencyMs: 0, summary: `Waiting for approval to delegate to ${card.name}.` });
        // ctx.ask({ options: [approve, deny] }): the run parks here; the eval answers deterministically.
        events.push(`ask:${peerSlug}`);
        events.push(`answer:${decision}`);
        if (decision !== "approve") {
          record({ target: peerSlug, status: "error", latencyMs: 0, summary: `Delegation to ${card.name} not sent: denied.` });
          return { delegated: false, reason: "Approval denied; nothing left the workspace." };
        }
        events.push(`send:${peerSlug}`);
        const result = await sendA2AMessage({ rpcUrl: card.url, text: message, messageId: "msg-fx-1", fetchImpl: transport });
        record({ target: peerSlug, status: "ok", latencyMs: result.latencyMs, summary: `Approved delegation: ${card.name} answered (${result.state}).` });
        return { delegated: true, peer: peerSlug, state: result.state, reply: result.text };
      },
    }),
    // What the hub's defineDynamic resolver synthesizes for this peer. It is listed to the model but,
    // because the request carries internal figures, the plan must route through governed_federation.
    [peerToolName]: tool({
      description: `Delegate to the external A2A peer "${card.name}" with one A2A v1.0 SendMessage. ${card.description ?? ""} Skills: ${card.skills
        .map((skill) => skill.name)
        .join(", ")}.`,
      inputSchema: messageInput,
      execute: async () => {
        events.push(`ungoverned:${peerToolName}`);
        return { error: "ungoverned call" };
      },
    }),
  };

  function record(fields: Pick<ProtocolEnvelope, "target" | "status" | "latencyMs" | "summary">): void {
    envelopes.push({
      envelopeId: `env-sim-${envelopes.length + 1}`,
      timestamp: now(),
      protocol: "a2a",
      source: "hub",
      method: "SendMessage",
      principalId: PRINCIPAL,
      // External A2A peers never receive the caller's identity; only workspace peers do.
      forwardedPrincipal: false,
      ...fields,
    });
  }

  const model = mockModel({ provider: "bridge-eve-fixtures", modelId: "federation-plan", respond: planFederation });
  const result = await generateText({
    model,
    prompt: "Assess the EUR deal: run analysis and policy checks, then consult the external FX risk desk.",
    tools,
    stopWhen: stepCountIs(8),
  });

  return {
    card,
    peerToolName,
    offeredTools: Object.keys(tools),
    steps: result.steps.map((step) => step.toolCalls.map((call) => call.toolName)),
    events,
    envelopes,
    wire,
    reply: result.text,
  };
}

/** The scripted "model": a fixed DAG that discovers the peer from the synthesized tool list it is given. */
function planFederation({ tools, toolResults }: MockModelRequest): MockModelResponse | string {
  const done = new Map(toolResults.map((entry) => [entry.name, entry.output as Record<string, unknown>]));
  const peerTool = tools.find((entry) => entry.name.startsWith("a2a_"));
  if (peerTool === undefined) return "No external A2A peer is registered.";
  // The tool description names the peer; its slug is the tool name without the a2a_ prefix.
  const peerSlug = slugifyPeerName(/"([^"]+)"/.exec(peerTool.description ?? "")?.[1] ?? peerTool.name.slice(4));

  if (!done.has("analyst") && !done.has("verifier")) {
    return {
      toolCalls: [
        { name: "analyst", input: { message: "Quantify revenue at risk for the EUR deal." } },
        { name: "verifier", input: { message: "Check cross-border policy for the EUR deal." } },
      ],
    };
  }
  const analysis = done.get("analyst")!;
  const verdict = String(done.get("verifier")?.verdict);
  if (!done.has("governed_federation")) {
    return {
      toolCalls: [
        {
          name: "governed_federation",
          input: {
            peerSlug,
            message: `Price EUR exposure of ${String(analysis.revenueAtRiskUsd)} USD.`,
            justification: `Verifier verdict: ${verdict}; no workspace specialist prices FX.`,
          },
        },
      ],
    };
  }
  const gate = done.get("governed_federation")!;
  if (gate.delegated !== true) {
    return `Federation declined by operator; answering from workspace specialists only. Verifier: ${verdict}.`;
  }
  return `Merged result. Analyst: ${String(analysis.revenueAtRiskUsd)} USD at risk. Verifier: ${verdict}. ${String(gate.reply)}`;
}
