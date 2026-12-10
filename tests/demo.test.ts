import { describe, expect, it } from "@effect/vitest";
import type { MockModelMessage, MockModelRequest, MockModelResponse, MockModelTool, MockModelToolResult } from "eve/evals";
import type { ToolContext } from "eve/tools";
import { Bash } from "just-bash";

import policyCheck from "../agents/verifier/agent/tools/policy_check";
import { approvalGranted, holdDecision, holdOutcome, isApprovalRequest } from "../app/_lib/approval";
import { CHAT_PRESETS } from "../app/_lib/presets";
import { buildDynamicToolName, normalizeAgentCard, sendA2AMessage, slugifyPeerName } from "../lib/a2a-helpers";
import { createDemoPeerHandler } from "../lib/demo/peer";
import { analystResponder, hubResponder, verifierResponder } from "../lib/demo/responders";
import { parseVerdictLine } from "../lib/verdict";

/**
 * The offline demo (`pnpm demo`) has to walk through the README's steps without a model: these
 * tests drive its scripted responders the way eve does (tool results, task receipts,
 * `<task_result>` messages, same-session reruns) against the real policy_check tool, the real
 * just-bash sandbox, and the demo A2A peer through the hub's own A2A client.
 */

const PEER_ORIGIN = "http://peer.test";
const peerFetch = (handler: (request: Request) => Promise<Response>) =>
  ((input: RequestInfo | URL, init?: RequestInit) => handler(new Request(input, init))) as typeof fetch;

type Respond = (request: MockModelRequest) => MockModelResponse | string;

const asResponse = (reply: MockModelResponse | string): MockModelResponse =>
  typeof reply === "string" ? { text: reply } : reply;

/** One eve session as a mock model sees it. Task results arrive as framework messages, not user turns. */
class Session {
  private readonly messages: MockModelMessage[] = [];
  private readonly userMessages: string[] = [];
  private readonly toolResults: MockModelToolResult[] = [];

  constructor(
    private readonly respond: Respond,
    private readonly tools: readonly MockModelTool[],
  ) {}

  say(text: string): void {
    this.userMessages.push(text);
    this.messages.push({ role: "user", text });
  }

  step(): MockModelResponse {
    return asResponse(
      this.respond({
        messages: [...this.messages],
        userMessages: [...this.userMessages],
        lastUserMessage: this.userMessages.at(-1) ?? null,
        userMessageCount: this.userMessages.length,
        tools: this.tools,
        toolResults: [...this.toolResults],
      }),
    );
  }

  result(id: string, name: string, output: unknown, isError = false): void {
    this.toolResults.push({ id, name, output, isError });
  }

  /** An async subagent call: a receipt now, its `<task_result>` later. */
  receipt(id: string, name: string, taskId: string): void {
    this.result(id, name, `Started task ${taskId}. Its result will arrive in a <task_result> message.`);
  }

  taskResult(taskId: string, tool: string, body: string, status = "completed"): void {
    this.messages.push({ role: "user", text: `<task_result id="${taskId}" tool="${tool}" status="${status}">${body}</task_result>` });
  }
}

const calls = (response: MockModelResponse) => response.toolCalls ?? [];
const callNamed = (response: MockModelResponse, name: string) => calls(response).find((call) => call.name === name);

/** A subagent's message as eve hands it over: a preamble, then the caller's text. */
const subagentMessage = (text: string) =>
  `You are a workspace specialist answering a call from the hub.\nIt may mention external delegation.\n\nCaller message:\n${text}`;

/** The verifier's whole turn: it calls the real policy_check, then reports. */
function runVerifier(hubMessage: string): string {
  const session = new Session(verifierResponder, [{ name: "policy_check" }]);
  session.say(subagentMessage(hubMessage));
  const call = callNamed(session.step(), "policy_check")!;
  session.result(call.id!, "policy_check", policyCheck.execute(call.input as never, {} as ToolContext));
  return session.step().text!;
}

/** The analyst's report when no sandbox is offered (the sandbox path has its own test). */
function runAnalyst(): string {
  const session = new Session(analystResponder, []);
  session.say(subagentMessage("Compute the exposure."));
  return session.step().text!;
}

/** The demo FX peer as the hub sees it once registered: its generated tool, described as dynamic_a2a does. */
async function registeredFxPeerTool(): Promise<MockModelTool> {
  const handler = createDemoPeerHandler({ origin: PEER_ORIGIN });
  const cardUrl = `${PEER_ORIGIN}/.well-known/agent-card.json`;
  const card = normalizeAgentCard(await (await handler(new Request(cardUrl))).json(), cardUrl);
  const slug = slugifyPeerName(card.name);
  return {
    name: buildDynamicToolName(slug),
    description:
      `Delegate to the external A2A peer "${card.name}" (peer slug: ${slug}) with one A2A v1.0 SendMessage. ` +
      `${card.description} Skills: ${card.skills.map((skill) => skill.name).join(", ")}. ` +
      `For anything carrying user data or internal figures, use governed_federation with peerSlug "${slug}" instead.`,
  };
}

const WORKSPACE_TOOLS: readonly MockModelTool[] = [
  { name: "analyst" },
  { name: "verifier" },
  { name: "governed_federation" },
  { name: "eve__task_wait" },
];

const preset = (id: string) => CHAT_PRESETS.find((entry) => entry.id === id)!.prompt;

/**
 * Drives one hub turn through fan-out, the wait for both specialists, and their results. Returns
 * the hub's next step: its governed_federation call, or its final text.
 */
function fanOutAndSettle(hub: Session, turn: number, verifierText?: string): MockModelResponse {
  const fanOut = hub.step();
  expect(calls(fanOut).map((call) => [call.id, call.name])).toEqual([
    [`demo-t${turn}-analyst`, "analyst"],
    [`demo-t${turn}-verifier`, "verifier"],
  ]);
  hub.receipt(`demo-t${turn}-analyst`, "analyst", `task-a${turn}`);
  hub.receipt(`demo-t${turn}-verifier`, "verifier", `task-v${turn}`);

  const wait = hub.step();
  expect(calls(wait).map((call) => call.name)).toEqual(["eve__task_wait"]);
  hub.result(calls(wait)[0]!.id!, "eve__task_wait", "Task results arrived.");

  const verifierInput = (callNamed(fanOut, "verifier")!.input as { message: string }).message;
  hub.taskResult(`task-a${turn}`, "analyst", runAnalyst());
  hub.taskResult(`task-v${turn}`, "verifier", verifierText ?? runVerifier(verifierInput));
  return hub.step();
}

describe("offline demo hub", () => {
  it("governed preset: asks before delegating, merges the peer's reply, and a same-session rerun can be kept", async () => {
    const fxTool = await registeredFxPeerTool();
    const peer = createDemoPeerHandler({ origin: PEER_ORIGIN });
    const hub = new Session(hubResponder, [...WORKSPACE_TOOLS, fxTool]);

    // Turn 1: Delegate.
    hub.say(preset("governed"));
    const ask = callNamed(fanOutAndSettle(hub, 1), "governed_federation");
    expect(ask?.id).toBe("demo-t1-governed");
    const input = ask!.input as { peerSlug: string; message: string; justification: string };
    expect(input.peerSlug).toBe("northwind-fx-risk-desk");
    expect(input.message).toContain("EUR 1,250,000");
    // Aggregates with "no customer names" are internal financial data, not personal: medium only.
    expect(input.justification).toContain("review (risk 0.15)");

    // governed_federation after "Delegate": one real SendMessage to the peer.
    const sent = await sendA2AMessage({ rpcUrl: `${PEER_ORIGIN}/a2a`, text: input.message, fetchImpl: peerFetch(peer) });
    hub.result("demo-t1-governed", "governed_federation", { delegated: true, peer: input.peerSlug, state: sent.state, reply: sent.text });
    const merged = hub.step().text!;
    expect(merged).toMatch(/^\*\*Merged answer\.\*\* Northwind FX Risk Desk quote NW-/);
    expect(merged).toContain("after your approval (ctx.ask)");

    // Turn 2, same session: a fresh plan, not turn 1's results replayed.
    hub.say(preset("governed"));
    const askAgain = callNamed(fanOutAndSettle(hub, 2), "governed_federation");
    expect(askAgain?.id).toBe("demo-t2-governed");
    hub.result("demo-t2-governed", "governed_federation", { delegated: false, reason: "Approval denied; nothing left the workspace." });
    const kept = hub.step().text!;
    expect(kept).toMatch(/^\*\*Kept in the workspace\.\*\* Approval denied; nothing left the workspace\./);
    expect(kept).toContain("refused at the trust boundary; nothing was sent");
  });

  it.each([
    ["the verifier denies", "Verdict: deny (risk 1)\n\nA critical rule fired.", true, "**Not delegated.**"],
    ["no external peer is registered", undefined, false, "**No external peer to ask.**"],
  ])("governed preset never asks to delegate when %s", async (_case, verifierText, withPeer, opening) => {
    const tools = withPeer ? [...WORKSPACE_TOOLS, await registeredFxPeerTool()] : WORKSPACE_TOOLS;
    const hub = new Session(hubResponder, tools);
    hub.say(preset("governed"));
    const reply = fanOutAndSettle(hub, 1, verifierText);
    expect(calls(reply)).toEqual([]);
    expect(reply.text).toMatch(new RegExp(`^${opening.replace(/[.*]/g, "\\$&")}`));
  });

  it("parallel preset: reconciles analyst and verifier inside the workspace", async () => {
    const hub = new Session(hubResponder, [...WORKSPACE_TOOLS, await registeredFxPeerTool()]);
    hub.say(preset("parallel"));
    const reply = fanOutAndSettle(hub, 1);
    expect(calls(reply)).toEqual([]);
    expect(reply.text).toMatch(/^\*\*Reconciled report\.\*\* .*\*\*EUR 1,250,000\*\*.*\*\*allow \(risk 0\)\*\*/);
  });

  it("discover preset: lists the registered peer's tool without calling anything", async () => {
    const fxTool = await registeredFxPeerTool();
    const hub = new Session(hubResponder, [...WORKSPACE_TOOLS, fxTool]);
    hub.say(preset("discover"));
    const reply = hub.step();
    expect(calls(reply)).toEqual([]);
    expect(reply.text).toContain(`| Northwind FX Risk Desk | \`${fxTool.name}\` | FX exposure |`);
  });
});

describe("offline demo analyst", () => {
  it("computes the exposure with python3 in the just-bash sandbox", async () => {
    const analyst = new Session(analystResponder, [{ name: "bash" }]);
    analyst.say(subagentMessage("Compute the exposure."));
    const call = callNamed(analyst.step(), "bash")!;
    const run = await new Bash({ python: true }).exec((call.input as { command: string }).command);
    expect(run.exitCode).toBe(0);
    analyst.result(call.id!, "bash", { stdout: run.stdout, stderr: run.stderr, exitCode: run.exitCode });

    // 420k + 310k + 285k + 235k; VaR = 1.645 * 8.2% / sqrt(12) * 1.25M ≈ 48,673.
    const report = analyst.step().text!;
    expect(report).toContain("| Total exposure | EUR 1,250,000 |");
    expect(report).toContain("| EUR 48,670 |");
    expect(report).toContain("| Largest deal | Lyon (33.6%) |");
    expect(report).toContain("Computed with `python3`");
  });
});

describe("demo A2A peer", () => {
  const handler = createDemoPeerHandler({ origin: PEER_ORIGIN });

  it("serves a v1.0 Agent Card the registry accepts, pointing at its JSON-RPC endpoint", async () => {
    const cardUrl = `${PEER_ORIGIN}/research/agent-card.json`;
    const card = normalizeAgentCard(await (await handler(new Request(cardUrl))).json(), cardUrl);
    expect(card.name).toBe("Contoso Market Research");
    expect(card.url).toBe(`${PEER_ORIGIN}/research/a2a`);
  });

  it("quotes a hedge over SendMessage from the hub's A2A client", async () => {
    const sent = await sendA2AMessage({
      rpcUrl: `${PEER_ORIGIN}/a2a`,
      text: "Quote an FX hedge for EUR 1,250,000 of receivables due in 3 months.",
      fetchImpl: peerFetch(handler),
    });
    expect(sent.state).toBe("TASK_STATE_COMPLETED");
    // 60% of 1.25M hedged; residual 500k * 1.645 * 8.2% / sqrt(12) ≈ 19,470.
    expect(sent.text).toContain("hedge 60% of the EUR 1,250,000 exposure (EUR 750,000) with 3-month forwards at 1.0842");
    expect(sent.text).toContain("Residual unhedged EUR 500,000 carries a 1-month VaR(95%) of about EUR 19,470");
  });

  it("rejects a JSON-RPC call without the A2A-Version header", async () => {
    const response = await handler(
      new Request(`${PEER_ORIGIN}/a2a`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "SendMessage", params: { message: { parts: [{ text: "EUR 5,000" }] } } }),
      }),
    );
    expect(await response.json()).toMatchObject({ id: 1, error: { code: -32009 } });
  });
});

describe("approval decisions", () => {
  /** governed_federation's ctx.ask, as eve projects it. */
  const governedAsk = {
    kind: "question",
    display: "confirmation",
    prompt: "Send this task to the external A2A peer?",
    options: [
      { id: "approve", label: "Delegate", style: "primary" },
      { id: "deny", label: "Keep in workspace", style: "danger" },
    ],
  } as const;

  it.each([
    [{ kind: "question", display: "confirmation" }, true],
    [{ kind: "approval" }, true],
    [{ kind: "question", display: "select" }, false],
    [{ kind: "question" }, false],
  ] as const)("isApprovalRequest(%j) is %s", (request, expected) => {
    expect(isApprovalRequest(request)).toBe(expected);
  });

  it.each([
    ["Delegate", "accepted", { interactionId: "i1", optionId: "approve" }, governedAsk, true],
    // eve settles every answered ask as accepted, Keep included: the option decides.
    ["Keep in workspace", "accepted", { interactionId: "i1", optionId: "deny" }, governedAsk, false],
    ["a danger-styled custom option", "accepted", { interactionId: "i1", optionId: "stop" }, { ...governedAsk, options: [{ id: "stop", label: "Stop", style: "danger" }] }, false],
    ["a built-in tool approval", "accepted", undefined, { kind: "approval", prompt: "Run it?" }, true],
    ["a declined ask", "declined", undefined, governedAsk, false],
    ["an expired ask", "expired", undefined, governedAsk, false],
  ] as const)("%s", (_case, outcome, answer, request, expected) => {
    expect(approvalGranted({ outcome, answer, request })).toBe(expected);
  });
});

describe("parseVerdictLine", () => {
  it.each([
    ["Verdict: review (risk 0.15)\n\n**Findings**", { verdict: "review", riskScore: 0.15 }],
    ["Verdict: **deny** (risk 1)", { verdict: "deny", riskScore: 1 }],
    ["**Verdict:** Allow (risk 0)", { verdict: "allow", riskScore: 0 }],
    ["The action looks fine to me.", undefined],
  ])("%j", (text, expected) => {
    expect(parseVerdictLine(text)).toEqual(expected);
  });
});

describe("holdOutcome", () => {
  const env = (id: string, timestamp: string, status: string) => ({
    id,
    source: "hub",
    target: "northwind-fx-risk-desk",
    timestamp,
    status,
  });
  // Newest first, as the envelope log orders them: an approved hold, then a denied one.
  const log = [
    env("denied-send", "2026-12-10T14:56:45Z", "error"),
    env("hold-2", "2026-12-10T14:56:41Z", "awaiting_approval"),
    env("approved-send", "2026-12-10T14:56:15Z", "ok"),
    env("hold-1", "2026-12-10T14:56:02Z", "awaiting_approval"),
    env("registered", "2026-12-10T14:47:15Z", "ok"),
  ];

  it("settles each hold with the first decision after it, not the latest one", () => {
    expect(holdOutcome(log[3]!, log)?.id).toBe("approved-send");
    expect(holdOutcome(log[1]!, log)?.id).toBe("denied-send");
  });

  it("leaves a hold with no later envelope unsettled", () => {
    expect(holdOutcome(log[1]!, log.slice(1))).toBeUndefined();
  });
  it("names the decision: approved (sent or failed), denied, or the ask's own end such as cancelled", () => {
    expect(holdDecision({})).toBe("approved");
    expect(holdDecision({ payloadPreview: { tool: "governed_federation", state: "completed" } })).toBe("approved");
    expect(holdDecision({ payloadPreview: { tool: "governed_federation", approval: "denied" } })).toBe("denied");
    expect(holdDecision({ payloadPreview: { tool: "governed_federation", approval: "cancelled" } })).toBe("cancelled");
  });
});
