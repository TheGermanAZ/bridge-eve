import type { MockModelRequest, MockModelResponse, MockModelTool, MockModelToolResult } from "eve/evals";
import { parseVerdictLine } from "../verdict";

/**
 * Deterministic "models" for the offline demo (`BRIDGE_MOCK_MODEL=1`). Each is an eve
 * `mockModel` responder: it reads the conversation and the tools on offer, and returns either a
 * tool call or the final text. The tools themselves are the real ones: the analyst runs Python in
 * its just-bash sandbox, the verifier calls `policy_check`, and the hub calls its workspace
 * subagents and `governed_federation`, which parks on `ctx.ask` and sends a real A2A
 * `SendMessage` once approved.
 *
 * The hub's plan, by request:
 *
 * - **governed** (mentions an external peer, the trust boundary, FX, a hand-off …):
 *   analyst ∥ verifier → governed_federation (ctx.ask) → merged reply.
 * - **parallel** (analysis, audit, compliance …): analyst ∥ verifier → reconciled reply.
 * - **discover**: lists the `a2a_<slug>` peer tools on offer, without calling any.
 * - anything else: says what the demo can do.
 */

type Reply = MockModelResponse | string;

// ---------------------------------------------------------------------------------------------
// Scenario
// ---------------------------------------------------------------------------------------------

/** Open EUR receivables the analyst sums; the same numbers are in the Python it runs. */
export const DEMO_DEALS = { Lyon: 420_000, Milan: 310_000, Porto: 285_000, Ghent: 235_000 } as const;
export const DEMO_ANNUAL_VOL = 0.082;
const Z95 = 1.645;

export interface ExposureSummary {
  readonly exposureEur: number;
  readonly monthlyVaR95Eur: number;
  readonly largestDeal: string;
  readonly largestShare: number;
}

/** What the sandbox computes, in TypeScript: the fallback when no `bash` tool is offered. */
export function computeExposure(deals: Readonly<Record<string, number>> = DEMO_DEALS): ExposureSummary {
  const entries = Object.entries(deals);
  const total = entries.reduce((sum, [, value]) => sum + value, 0);
  const [largestDeal, largestValue] = entries.reduce((best, entry) => (entry[1] > best[1] ? entry : best));
  return {
    exposureEur: total,
    monthlyVaR95Eur: Math.round((Z95 * (DEMO_ANNUAL_VOL / Math.sqrt(12)) * total) / 10) * 10,
    largestDeal,
    largestShare: Math.round((largestValue / total) * 1000) / 1000,
  };
}

/** The analyst's sandbox program: stdlib-only Python that prints one JSON line. */
export const ANALYST_PYTHON = [
  "import json, math",
  `deals = ${JSON.stringify(DEMO_DEALS)}`,
  "total = sum(deals.values())",
  `var95 = int(round(${Z95} * ${DEMO_ANNUAL_VOL} / math.sqrt(12) * total, -1))`,
  "top = max(deals, key=deals.get)",
  'print(json.dumps({"exposureEur": total, "monthlyVaR95Eur": var95, "largestDeal": top, "largestShare": round(deals[top] / total, 3)}))',
].join("\n");

export const ANALYST_COMMAND = `python3 -c '${ANALYST_PYTHON}'`;

// ---------------------------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------------------------

const eur = (value: number) => `EUR ${Math.round(value).toLocaleString("en-US")}`;
const has = (tools: readonly MockModelTool[], name: string) => tools.some((tool) => tool.name === name);

/**
 * Prefix for the tool-call ids a responder emits in the current user turn. `toolResults` holds
 * every result in the conversation, so filtering by this prefix scopes a plan to one turn and a
 * rerun in the same session plans afresh.
 */
export function turnPrefix(request: Pick<MockModelRequest, "userMessageCount">): string {
  return `demo-t${request.userMessageCount}-`;
}

function resultsThisTurn(request: MockModelRequest): Map<string, MockModelToolResult> {
  const prefix = turnPrefix(request);
  const found = new Map<string, MockModelToolResult>();
  for (const result of request.toolResults) {
    if (!result.id.startsWith(prefix)) continue;
    found.set(result.id.slice(prefix.length).split("#")[0]!, result);
  }
  return found;
}

/** `<task_result id="…" tool="…" status="…">body</task_result>` messages, by task id. */
function taskResults(request: MockModelRequest): Map<string, { readonly status: string; readonly body: string }> {
  const found = new Map<string, { status: string; body: string }>();
  const pattern = /<task_result id="([^"]*)" tool="[^"]*" status="([^"]*)">([\s\S]*?)<\/task_result>/g;
  for (const message of request.messages) {
    for (const match of message.text.matchAll(pattern)) found.set(match[1]!, { status: match[2]!, body: match[3]! });
  }
  return found;
}

/** A call's settled output. Agent calls (and other tasks) settle later, in a `<task_result>`. */
export interface CallOutcome {
  readonly pending: boolean;
  readonly output: unknown;
  readonly isError: boolean;
}

/**
 * What became of the call this turn emitted under `key`: `undefined` when it was never made,
 * `pending` while its task is still working.
 */
export function callOutcome(request: MockModelRequest, key: string): CallOutcome | undefined {
  const result = resultsThisTurn(request).get(key);
  if (result === undefined) return undefined;
  const receipt = /^(?:Started|Sent to) task (\S+?)\./.exec(outputText(result.output).trim());
  if (receipt === null) return { pending: false, output: result.output, isError: result.isError };
  const settled = taskResults(request).get(receipt[1]!);
  if (settled === undefined) return { pending: true, output: undefined, isError: false };
  return { pending: false, output: settled.body, isError: settled.status !== "completed" };
}

/** eve's wait tool: holds the turn until a task result arrives. */
const TASK_WAIT_TOOL = "eve__task_wait";

/** Waits for pending tasks: through eve's wait tool when offered, else by replying briefly. */
function waitForTasks(request: MockModelRequest, what: string): Reply {
  if (!has(request.tools, TASK_WAIT_TOOL)) return `Waiting for ${what}.`;
  const waits = [...resultsThisTurn(request).keys()].filter((key) => key.startsWith("wait-")).length;
  return { toolCalls: [{ id: `${turnPrefix(request)}wait-${waits + 1}`, name: TASK_WAIT_TOOL, input: {} }] };
}

/** A subagent sees the caller's text after eve's "Caller message:" preamble. */
export function callerMessage(text: string): string {
  const marker = "Caller message:";
  const at = text.lastIndexOf(marker);
  return (at === -1 ? text : text.slice(at + marker.length)).trim();
}

/** Best-effort text of a tool or subagent output. */
export function outputText(output: unknown): string {
  if (typeof output === "string") return output;
  if (output && typeof output === "object") {
    const record = output as Record<string, unknown>;
    for (const key of ["text", "reply", "response", "message", "stdout", "output", "result"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim() !== "") return value;
    }
  }
  try {
    return JSON.stringify(output) ?? "";
  } catch {
    return String(output);
  }
}

function asRecord(output: unknown): Record<string, unknown> | undefined {
  if (output && typeof output === "object" && !Array.isArray(output)) return output as Record<string, unknown>;
  if (typeof output === "string") {
    const start = output.indexOf("{");
    if (start === -1) return undefined;
    try {
      const parsed: unknown = JSON.parse(output.slice(start, output.lastIndexOf("}") + 1));
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}


// ---------------------------------------------------------------------------------------------
// analyst
// ---------------------------------------------------------------------------------------------

/** Reads the sandbox's JSON line back, from a raw `bash` result or its model projection. */
export function parseExposure(output: unknown): ExposureSummary | undefined {
  const record = asRecord(output);
  const stdout = record && typeof record.stdout === "string" ? record.stdout : undefined;
  const parsed = stdout !== undefined ? asRecord(stdout) : record;
  if (!parsed) return undefined;
  const { exposureEur, monthlyVaR95Eur, largestDeal, largestShare } = parsed;
  if (typeof exposureEur !== "number" || typeof monthlyVaR95Eur !== "number") return undefined;
  return {
    exposureEur,
    monthlyVaR95Eur,
    largestDeal: typeof largestDeal === "string" ? largestDeal : "n/a",
    largestShare: typeof largestShare === "number" ? largestShare : 0,
  };
}

export function analystResponder(request: MockModelRequest): Reply {
  const run = callOutcome(request, "python");
  if (run === undefined && has(request.tools, "bash")) {
    return {
      text: "Computing the EUR exposure in the sandbox.",
      toolCalls: [{ id: `${turnPrefix(request)}python`, name: "bash", input: { command: ANALYST_COMMAND, timeout: 60 } }],
    };
  }
  if (run?.pending) return waitForTasks(request, "the sandbox");
  const sandboxed = run !== undefined && !run.isError ? parseExposure(run.output) : undefined;
  const summary = sandboxed ?? computeExposure();
  return [
    `**EUR exposure: ${eur(summary.exposureEur)}** across ${Object.keys(DEMO_DEALS).length} open receivables.`,
    "",
    "| Metric | Value |",
    "| --- | --- |",
    `| Total exposure | ${eur(summary.exposureEur)} |`,
    `| 1-month VaR (95%, ${(DEMO_ANNUAL_VOL * 100).toFixed(1)}% annual vol) | ${eur(summary.monthlyVaR95Eur)} |`,
    `| Largest deal | ${summary.largestDeal} (${(summary.largestShare * 100).toFixed(1)}%) |`,
    "",
    sandboxed ? "Computed with `python3` in the just-bash sandbox." : "Computed in-process (the sandbox result was unavailable).",
  ].join("\n");
}

// ---------------------------------------------------------------------------------------------
// verifier
// ---------------------------------------------------------------------------------------------

export interface PolicyFacts {
  readonly action: string;
  readonly dataClasses: readonly string[];
  readonly destination: "workspace" | "external-a2a";
  readonly humanApproved: boolean;
}

/** The facts the verifier hands `policy_check`, read from the hub's request. */
export function policyFacts(message: string): PolicyFacts {
  const external = /\bexternal\b|outside the workspace|a2a peer|third[- ]party|fx desk/i.test(message);
  const classes = ["internal"];
  if (/exposure|revenue|figure|financ|\bEUR\b|\bUSD\b|\d{3,}/i.test(message)) classes.push("financial");
  // "no customer names" must not read as personal data, so match only positive phrasings.
  if (/personal data|e-?mail address|customer records|home address/i.test(message)) classes.push("personal");
  const action = message.replace(/\s+/g, " ").trim().slice(0, 300) || "Unspecified action";
  return { action, dataClasses: classes, destination: external ? "external-a2a" : "workspace", humanApproved: false };
}

interface PolicyResult {
  readonly verdict: string;
  readonly riskScore: number;
  readonly findings: readonly { rule: string; severity: string; detail: string }[];
  readonly requiredControls: readonly string[];
}

function parsePolicy(output: unknown): PolicyResult | undefined {
  const record = asRecord(output);
  if (!record || typeof record.verdict !== "string") return undefined;
  return {
    verdict: record.verdict,
    riskScore: typeof record.riskScore === "number" ? record.riskScore : 0,
    findings: Array.isArray(record.findings) ? (record.findings as PolicyResult["findings"]) : [],
    requiredControls: Array.isArray(record.requiredControls) ? (record.requiredControls as string[]) : [],
  };
}

export function verifierResponder(request: MockModelRequest): Reply {
  const check = callOutcome(request, "policy");
  const facts = policyFacts(callerMessage(request.lastUserMessage ?? ""));
  if (check === undefined && has(request.tools, "policy_check")) {
    return {
      text: "Checking the action against the mesh policy rules.",
      toolCalls: [{ id: `${turnPrefix(request)}policy`, name: "policy_check", input: facts }],
    };
  }
  if (check?.pending) return waitForTasks(request, "policy_check");
  const policy = (check && !check.isError ? parsePolicy(check.output) : undefined) ?? {
    verdict: facts.destination === "workspace" ? "allow" : "review",
    riskScore: facts.destination === "workspace" ? 0 : 0.15,
    findings: [],
    requiredControls: [],
  };
  const findings = policy.findings.length
    ? policy.findings.map((f) => `- \`${f.rule}\` (${f.severity}): ${f.detail}`)
    : ["- None. No rule fired for this action."];
  const controls = policy.requiredControls.length ? policy.requiredControls.map((c) => `- ${c}`) : ["- None."];
  const reasoning =
    policy.verdict === "allow"
      ? "The data stays inside the workspace, so no egress rule applies."
      : policy.verdict === "review"
        ? "Internal financial figures would leave the workspace, so a person must approve the hand-off and only aggregates may be sent."
        : "A critical rule fired; the action must not proceed.";
  return [
    `Verdict: ${policy.verdict} (risk ${policy.riskScore})`,
    "",
    "**Findings**",
    ...findings,
    "",
    "**Required controls**",
    ...controls,
    "",
    `**Reasoning** ${reasoning}`,
  ].join("\n");
}

// ---------------------------------------------------------------------------------------------
// hub
// ---------------------------------------------------------------------------------------------

export type HubPlan = "governed" | "parallel" | "discover" | "help";

export function classifyHubRequest(text: string): HubPlan {
  if (/\bdiscover\b|capabilit|list (the |all |every )?(registered )?peers|agent cards?\b/i.test(text)) return "discover";
  if (/trust boundary|\bexternal\b|governed|cross-boundary|outside the workspace|\bfx\b|hand-?off|third[- ]party/i.test(text)) {
    return "governed";
  }
  if (/analy|verif|audit|complian|forecast|exposure|\brisk\b|numbers|\bdeal\b/i.test(text)) return "parallel";
  return "help";
}

/** The peer slug a generated `a2a_<slug>` tool targets: from its description, else its name. */
export function peerSlugOf(tool: MockModelTool): string {
  const fromDescription = /\(peer slug: ([a-z0-9][a-z0-9-]*)\)/.exec(tool.description ?? "")?.[1];
  return fromDescription ?? tool.name.replace(/^a2a_/, "").replace(/_/g, "-");
}

function peerNameOf(tool: MockModelTool): string {
  return /"([^"]+)"/.exec(tool.description ?? "")?.[1] ?? peerSlugOf(tool);
}

/** The external peer the governed plan hands FX pricing to: an FX-capable one first. */
export function choosePeerTool(tools: readonly MockModelTool[]): MockModelTool | undefined {
  const peers = tools.filter((tool) => tool.name.startsWith("a2a_"));
  return peers.find((tool) => /\bfx\b|currency/i.test(tool.description ?? "")) ?? peers[0];
}

const HOPS_WORKSPACE = [
  "1. you → hub: one session turn, over whichever door you used (web, MCP, A2A, or ACP)",
  "2. hub → analyst ∥ verifier: workspace subagents in one parallel step, your principal forwarded",
];

function fanOut(request: MockModelRequest, plan: "governed" | "parallel"): Reply {
  const prefix = turnPrefix(request);
  const external = plan === "governed";
  return {
    text: "Fanning out to analyst and verifier in parallel.",
    toolCalls: [
      {
        id: `${prefix}analyst`,
        name: "analyst",
        input: { message: "Compute the total EUR exposure, 1-month VaR (95%), and largest deal for our open EUR receivables." },
      },
      {
        id: `${prefix}verifier`,
        name: "verifier",
        input: {
          message: external
            ? "Proposed action: share the aggregate EUR exposure figure (internal financial data, no customer names) with an external A2A FX desk to get a hedge quote."
            : "Proposed action: compute and report our aggregate EUR exposure for an internal risk review; the result stays inside the workspace.",
        },
      },
    ],
  };
}

function discover(request: MockModelRequest): string {
  const peers = request.tools.filter((tool) => tool.name.startsWith("a2a_"));
  const lines = peers.map((tool) => {
    const description = tool.description ?? "";
    const skills = /Skills: ([^.]*)\./.exec(description)?.[1] ?? "none advertised";
    const reachable = /last probe failed/i.test(description) ? "last probe failed" : "reachable at registration";
    return `| ${peerNameOf(tool)} | \`${tool.name}\` | ${skills} | ${reachable} |`;
  });
  const workspace = ["analyst", "verifier"].filter((name) => has(request.tools, name));
  return [
    peers.length
      ? `**${peers.length} external A2A ${peers.length === 1 ? "peer" : "peers"}** registered, each with a generated tool:`
      : "**No external A2A peers** are registered yet. Register one in the Peers panel and it gets an `a2a_<slug>` tool on the next turn.",
    ...(peers.length ? ["", "| Peer | Tool | Skills | Status |", "| --- | --- | --- | --- |", ...lines] : []),
    "",
    `Workspace specialists (subagents, principal forwarded): ${workspace.map((name) => `\`${name}\``).join(", ") || "none"}.`,
    "The sample card (example.com) never answers, so it has no tool.",
  ].join("\n");
}

const HELP = [
  "This hub is running on the **offline demo model** (`BRIDGE_MOCK_MODEL=1`), which follows a fixed plan instead of reasoning freely. Try:",
  "",
  "- **Governed cross-boundary delegation**: analyst ∥ verifier, then a hand-off to the external FX desk that waits for your approval.",
  "- **Run parallel analysis and compliance audit**: analyst ∥ verifier, reconciled into one report.",
  "- **Discover registered A2A capabilities**: lists every external peer's generated tool.",
].join("\n");

export function hubResponder(request: MockModelRequest): Reply {
  const plan = classifyHubRequest(request.lastUserMessage ?? "");
  if (plan === "discover") return discover(request);
  if (plan === "help") return HELP;

  const analyst = callOutcome(request, "analyst");
  const verifier = callOutcome(request, "verifier");
  if (analyst === undefined || verifier === undefined) return fanOut(request, plan);
  const waiting = [analyst.pending && "analyst", verifier.pending && "verifier"].filter(Boolean);
  if (waiting.length > 0) return waitForTasks(request, waiting.join(" and "));

  const analystText = outputText(analyst.output);
  const verifierText = outputText(verifier.output);
  const failed = [
    ...(analyst.isError ? [`analyst: ${analystText.slice(0, 200)}`] : []),
    ...(verifier.isError ? [`verifier: ${verifierText.slice(0, 200)}`] : []),
  ];
  if (failed.length > 0) return `**Partial result.** A workspace specialist failed, so I stopped here. ${failed.join("; ")}`;

  const exposure = /Total exposure \| EUR ([\d,]+)/.exec(analystText)?.[1] ?? "n/a";
  const varLine = /1-month VaR[^|]*\| (EUR [\d,]+)/.exec(analystText)?.[1] ?? "n/a";
  const verdict = parseVerdictLine(verifierText);
  const verdictText = verdict ? `${verdict.verdict} (risk ${verdict.riskScore})` : "no verdict";
  const figures = `Analyst: EUR ${exposure} exposure, 1-month VaR ${varLine}. Verifier: ${verdictText}.`;

  if (plan === "parallel") {
    return [
      `**Reconciled report.** Our open EUR receivables total **EUR ${exposure}**, with a 1-month VaR(95%) of **${varLine}**. The verifier returned **${verdictText}** for keeping this internal.`,
      "",
      "**Hops**",
      ...HOPS_WORKSPACE,
    ].join("\n");
  }

  if (verdict === undefined || verdict.verdict === "deny") {
    return `**Not delegated.** The verifier returned **${verdictText}**, so nothing leaves the workspace. ${figures}`;
  }
  const peer = choosePeerTool(request.tools);
  if (peer === undefined) {
    return `**No external peer to ask.** ${figures} Register an A2A peer in the Peers panel, then ask again.`;
  }

  const gate = callOutcome(request, "governed");
  if (gate === undefined) {
    return {
      text: `The FX quote needs ${peerNameOf(peer)}, outside the workspace, so I'm asking you first.`,
      toolCalls: [
        {
          id: `${turnPrefix(request)}governed`,
          name: "governed_federation",
          input: {
            peerSlug: peerSlugOf(peer),
            message: `Quote an FX hedge for EUR ${exposure} of receivables due in 3 months. Aggregate figure only; no customer names.`,
            justification: `Verifier: ${verdictText}. FX pricing isn't available inside the workspace, and only the aggregate exposure is shared.`,
          },
        },
      ],
    };
  }
  if (gate.pending) return waitForTasks(request, "your decision");

  const outcome = asRecord(gate.output) ?? {};
  const hopExternal = `3. hub → ${peerNameOf(peer)}: A2A v1.0 SendMessage`;
  if (!gate.isError && outcome.delegated === true) {
    return [
      `**Merged answer.** ${String(outcome.reply ?? "")}`,
      "",
      `- Analyst: EUR ${exposure} exposure, 1-month VaR ${varLine}.`,
      `- Verifier: ${verdictText}; you approved the hand-off.`,
      "",
      "**Hops**",
      ...HOPS_WORKSPACE,
      `${hopExternal} after your approval (ctx.ask); your identity was not forwarded`,
    ].join("\n");
  }
  const reason = typeof outcome.reason === "string" ? outcome.reason : outputText(gate.output).slice(0, 200);
  return [
    `**Kept in the workspace.** ${reason}`,
    "",
    `Answering from the workspace specialists only. ${figures} Without an external quote, a common internal default is to hedge about half of the EUR ${exposure} exposure with forwards.`,
    "",
    "**Hops**",
    ...HOPS_WORKSPACE,
    `${hopExternal} refused at the trust boundary; nothing was sent`,
  ].join("\n");
}
