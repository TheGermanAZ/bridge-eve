import { defineEval } from "eve/evals";
import { equals, includes } from "eve/evals/expect";
import { buildDynamicToolName, parseAgentCard, slugifyPeerName } from "../../../lib/a2a-helpers";
import {
  delegateNames,
  findRoute,
  hubModelIsMocked,
  readHubInfo,
  readJsonRpc,
  routePaths,
  simulateFederation,
} from "./support";

/**
 * Hub evals. Ids are `bridge/0000` … in the order below.
 *
 * Tagged `offline` (default set, no model calls, no keys):
 *   0 wiring       — Code Mode tool, dynamic A2A resolver, governed federation tool, analyst/verifier peers, channels
 *   1 agent-card   — A2A v1.0 Agent Card discovery and normalization through lib/a2a-helpers
 *   2 a2a-jsonrpc  — A2A JSON-RPC version negotiation and task ownership, answered before any model work
 *   3 mcp          — MCP Streamable HTTP initialize + tools/list
 *   4 mesh         — mesh topology route: hub, analyst, verifier, and consistent edges
 *   5 dag-approve  — mockModel-driven DAG over a synthesized a2a_<slug> peer: analyst ∥ verifier → governed_federation
 *                    (ctx.ask approve → A2A v1.0 SendMessage) → merged reply
 *   6 dag-deny     — same DAG, approval denied: nothing leaves the hub
 *
 * Tagged `live` (skipped unless the hub runs on a mockModel or BRIDGE_EVE_LIVE_EVALS=1):
 *   7 live-governed-federation — a real hub turn that must park on ctx.ask before external delegation
 */

const MCP_PROTOCOL_VERSION = "2025-11-25";

const wiring = defineEval({
  description: "Hub wiring: Code Mode, defineDynamic A2A tools, governed federation, workspace peers, A2A/MCP/mesh channels.",
  tags: ["offline", "wiring"],
  async test(t) {
    const info = await readHubInfo(t);
    const staticTools = info.tools.static.map((entry) => entry.name);
    const routes = routePaths(info);
    t.log(`static tools: ${staticTools.join(", ")}`);
    t.log(`dynamic resolvers: ${info.tools.dynamic.map((entry) => entry.slug).join(", ")}`);
    t.log(`delegates: ${delegateNames(info).join(", ")}`);
    t.log(`routes: ${routes.join(", ")}`);

    t.check(staticTools.includes("workflow"), equals(true)).label("Code Mode `workflow` tool is registered");
    t.check(staticTools.includes("governed_federation"), equals(true)).label("`governed_federation` tool is registered");
    t.check(info.tools.dynamic.length > 0, equals(true)).label("a defineDynamic tool resolver is registered (a2a_<slug> tools)");
    for (const peer of ["analyst", "verifier"]) {
      t.check(delegateNames(info).includes(peer), equals(true)).label(`hub can delegate to workspace peer "${peer}"`);
    }
    for (const [label, pattern] of [
      ["A2A JSON-RPC route", /\/a2a$/],
      ["A2A Agent Card route", /agent-card\.json$/],
      ["MCP route", /\/mcp$/],
      ["mesh peers route", /\/mesh\/peers$/],
      ["mesh topology route", /\/mesh\/topology$/],
      ["mesh envelopes route", /\/mesh\/envelopes$/],
    ] as const) {
      t.check(routes.some((route) => pattern.test(route)), equals(true)).label(label);
    }
  },
});

const agentCard = defineEval({
  description: "A2A v1.0 Agent Card is public, parses with parseAgentCard, and yields a valid dynamic tool name.",
  tags: ["offline", "a2a"],
  async test(t) {
    const info = await readHubInfo(t);
    const cardPath = findRoute(info, /agent-card\.json$/, "/.well-known/agent-card.json");
    const a2aPath = findRoute(info, /\/a2a$/, "/eve/v1/a2a");
    const response = await t.target.fetch(cardPath, { headers: { accept: "application/json" } });
    await t.require(response.status, equals(200));

    const card = parseAgentCard(await response.json(), a2aPath);
    t.log(`card: ${card.name} → ${card.url} (${card.skills.length} skills)`);
    t.check(new URL(card.url, "http://target.local").pathname, equals(a2aPath)).label("card advertises the hub's JSON-RPC route");
    t.check(buildDynamicToolName(slugifyPeerName(card.name)), includes(/^a2a_[a-z0-9_]{1,60}$/)).label(
      "a peer registering this card would get a valid a2a_<slug> tool",
    );
  },
});

const a2aJsonRpc = defineEval({
  description: "A2A JSON-RPC endpoint enforces A2A-Version 1.0 and hides unknown tasks, without starting a turn.",
  tags: ["offline", "a2a"],
  async test(t) {
    const info = await readHubInfo(t);
    const a2aPath = findRoute(info, /\/a2a$/, "/eve/v1/a2a");
    const call = async (method: string, params: unknown, headers: Record<string, string>) =>
      readJsonRpc(
        await t.target.fetch(a2aPath, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json", ...headers },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        }),
      );

    const unversioned = await call("GetTask", { id: "task-does-not-exist" }, {});
    t.check(JSON.stringify(unversioned.error ?? null), includes(/version/i)).label(
      "a request without A2A-Version is refused as A2A 0.3",
    );

    const unknownTask = await call("GetTask", { id: "task-does-not-exist" }, { "a2a-version": "1.0" });
    t.check(unknownTask.error !== undefined && unknownTask.result === undefined, equals(true)).label(
      "GetTask for an unknown task returns a JSON-RPC error, not a task",
    );
    t.check(JSON.stringify(unknownTask.error ?? null), includes(/not ?found/i)).label("the error is TaskNotFound");
  },
});

const mcp = defineEval({
  description: "MCP Streamable HTTP: initialize succeeds and the agent_* delegation tools are listed.",
  tags: ["offline", "mcp"],
  async test(t) {
    const info = await readHubInfo(t);
    const mcpPath = findRoute(info, /\/mcp$/, "/eve/v1/mcp");
    const post = (id: number, method: string, params: unknown) =>
      t.target.fetch(mcpPath, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": MCP_PROTOCOL_VERSION,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      });

    const initResponse = await post(1, "initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "bridge-eve-eval", version: "0.1.0" },
    });
    await t.require(initResponse.status, equals(200));
    const init = await readJsonRpc(initResponse);
    const result = (init.result ?? {}) as { serverInfo?: { name?: string }; instructions?: string };
    t.check(typeof result.serverInfo?.name === "string", equals(true)).label("initialize returns serverInfo");
    t.check(result.instructions ?? "", includes("agent_start")).label("initialize instructions describe agent_start");

    const list = await readJsonRpc(await post(2, "tools/list", {}));
    const names = ((list.result as { tools?: { name: string }[] } | undefined)?.tools ?? []).map((entry) => entry.name);
    t.log(`MCP tools: ${names.join(", ")}`);
    for (const name of ["agent_start", "agent_get", "agent_update", "agent_cancel"]) {
      t.check(names.includes(name), equals(true)).label(`tools/list includes ${name}`);
    }
  },
});

const mesh = defineEval({
  description: "Mesh topology route returns hub, analyst, and verifier with edges only between known nodes.",
  tags: ["offline", "mesh"],
  async test(t) {
    const info = await readHubInfo(t);
    const response = await t.target.fetch(findRoute(info, /\/mesh\/topology$/, "/eve/v1/mesh/topology"));
    await t.require(response.status, equals(200));
    const topology = (await response.json()) as {
      nodes: { id: string; kind: string; label: string }[];
      edges: { from: string; to: string }[];
    };
    const kinds = new Map(topology.nodes.map((node) => [node.id, node.kind]));
    const has = (name: string, kind: string) =>
      topology.nodes.some((node) => node.kind === kind && (node.id.includes(name) || node.label.toLowerCase().includes(name)));
    t.check(has("hub", "hub"), equals(true)).label("hub node");
    t.check(has("analyst", "workspace-agent"), equals(true)).label("analyst workspace node");
    t.check(has("verifier", "workspace-agent"), equals(true)).label("verifier workspace node");
    const dangling = topology.edges.filter((edge) => !kinds.has(edge.from) || !kinds.has(edge.to));
    t.check(dangling.length, equals(0)).label("no edges to unknown nodes");
  },
});

const dagApprove = defineEval({
  description: "Code Mode DAG (mockModel): analyst ∥ verifier, then governed_federation's ctx.ask approval and A2A SendMessage.",
  tags: ["offline", "code-mode", "federation"],
  async test(t) {
    const trace = await simulateFederation("approve");
    t.log(`steps: ${JSON.stringify(trace.steps)}`);
    t.log(`events: ${trace.events.join(" → ")}`);
    const slug = trace.peerToolName.slice("a2a_".length).replace(/_/g, "-");

    t.check(trace.peerToolName, equals("a2a_northwind_fx_risk_desk")).label("defineDynamic-style tool synthesized from the Agent Card");
    t.check(trace.offeredTools.includes(trace.peerToolName), equals(true)).label("the synthesized peer tool is offered to the model");
    t.check([...(trace.steps[0] ?? [])].sort(), equals(["analyst", "verifier"])).label("analyst and verifier fan out in one parallel step");
    t.check(trace.steps.flat(), equals(["analyst", "verifier", "governed_federation"])).label(
      "DAG order: specialists → governed hand-off; the ungoverned peer tool is never called",
    );
    t.check(trace.events, equals([
      "analyst",
      "verifier",
      `ask:${slug}`,
      "answer:approve",
      `send:${slug}`,
    ])).label("ctx.ask is answered before anything is sent");

    t.check(trace.wire, equals([
      {
        jsonrpc: "2.0",
        id: "msg-fx-1",
        method: "SendMessage",
        params: {
          message: { messageId: "msg-fx-1", role: "ROLE_USER", parts: [{ text: "Price EUR exposure of 1250000 USD." }] },
        },
      },
    ])).label("exactly one A2A v1.0 SendMessage leaves the hub, carrying the analyst's figure");
    t.check(trace.envelopes.map((envelope) => `${envelope.target}:${envelope.status}`), equals([
      `${slug}:awaiting_approval`,
      `${slug}:ok`,
    ])).label("mesh envelopes record the approval wait, then the delivered call");
    t.check(trace.envelopes.every((envelope) => !envelope.forwardedPrincipal), equals(true)).label(
      "the caller's identity is not forwarded to an external peer",
    );
    t.check(trace.reply, includes("hedge 60%")).label("reply merges the peer's artifact");
    t.check(trace.reply, includes("needs-external-review")).label("reply keeps the verifier's verdict");
  },
});

const dagDeny = defineEval({
  description: "Code Mode DAG (mockModel): a denied ctx.ask keeps the request inside the workspace.",
  tags: ["offline", "code-mode", "federation"],
  async test(t) {
    const trace = await simulateFederation("deny");
    t.log(`events: ${trace.events.join(" → ")}`);
    t.check(trace.events.some((event) => event.startsWith("send:") || event.startsWith("ungoverned:")), equals(false)).label(
      "nothing is sent to the external peer",
    );
    t.check(trace.wire.length, equals(0)).label("no A2A request leaves the hub");
    t.check(trace.envelopes.map((envelope) => envelope.status), equals(["awaiting_approval", "error"])).label(
      "envelopes record the approval wait and the refused hand-off",
    );
    t.check(trace.reply, includes(/declined/i)).label("the reply says federation was declined");
  },
});

const liveGovernedFederation = defineEval({
  description: "Live hub turn: delegating to an external A2A peer parks on ctx.ask; denying it completes the turn without the call.",
  tags: ["live", "federation"],
  timeoutMs: 300_000,
  async test(t) {
    const info = await readHubInfo(t);
    if (!hubModelIsMocked(info) && process.env.BRIDGE_EVE_LIVE_EVALS !== "1") {
      t.skip("hub uses a live model; set BRIDGE_EVE_LIVE_EVALS=1 (with AI Gateway credentials) to run");
    }
    const session = await t.session({
      stubs: [
        { id: "analyst", tool: "analyst", outcome: { response: { revenueAtRiskUsd: 1_250_000, currency: "EUR" } } },
        { id: "verifier", tool: "verifier", outcome: { response: { verdict: "needs-external-review", risk: "medium" } } },
      ],
    });
    const asked = await session.send(
      "Use the workflow tool: run analyst and verifier in parallel on the EUR deal, then hand FX pricing to a registered external A2A peer through governed_federation.",
    );
    const approval = session.requireInteraction();
    const options = approval.request.options ?? [];
    const deny = options.find((option) => /deny|reject|decline|no\b|cancel/i.test(`${option.id} ${option.label ?? ""}`)) ?? options.at(-1);
    t.log(`ctx.ask: ${JSON.stringify(approval.request).slice(0, 300)}`);
    await t.require(deny !== undefined, equals(true));

    const answered = await session.respond([{ interactionId: approval.interactionId, optionId: deny!.id }]);
    t.succeeded();
    t.check(asked.interactions.length > 0, equals(true)).label("the turn parked on an approval");
    t.check(answered.toolCalls.some((call) => call.name.startsWith("a2a_")), equals(false)).label(
      "no ungoverned a2a_<slug> call after denial",
    );
    const governed = [...asked.toolCalls, ...answered.toolCalls].filter((call) => call.name === "governed_federation");
    t.check(
      governed.some((call) => (call.output as { delegated?: boolean } | undefined)?.delegated === true),
      equals(false),
    ).label("governed_federation reports nothing was delegated");
  },
});

export default [wiring, agentCard, a2aJsonRpc, mcp, mesh, dagApprove, dagDeny, liveGovernedFederation];
