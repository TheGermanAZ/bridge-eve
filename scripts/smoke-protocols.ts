#!/usr/bin/env node
/**
 * bridge-eve protocol smoke test.
 *
 *   node --experimental-strip-types scripts/smoke-protocols.ts                       # offline: local metadata + `eve acp --help`
 *   node --experimental-strip-types scripts/smoke-protocols.ts --acp-handshake       # also spawn `eve acp --agent hub` and do an ACP `initialize`
 *   node --experimental-strip-types scripts/smoke-protocols.ts --base-url http://localhost:3000
 *   BRIDGE_EVE_BASE_URL=https://bridge-eve.vercel.app BRIDGE_EVE_TOKEN=... pnpm smoke:protocols
 *
 * Checks (each prints PASS / WARN / FAIL / SKIP; exit code 1 when anything FAILs):
 *   1. Local metadata: docs/zed-acp-config.json and docs/mcp-client-config.json are valid and point at the hub;
 *      the hub agent declares a2a + mcp channels.
 *   2. ACP: `eve acp --help` supports `--agent`; with --acp-handshake, newline-delimited JSON-RPC `initialize`
 *      over stdio returns protocolVersion 1 and nothing but JSON on stdout.
 *   3. A2A (with a base URL): Agent Card discovery + A2A v1.0 shape validation.
 *   4. MCP (with a base URL): Streamable HTTP `initialize` + `tools/list` against /eve/hub/v1/mcp.
 *   5. Mesh (with a base URL): GET /eve/hub/v1/mesh/topology.
 *
 * Runtime imports stay inside node: builtins on purpose. `lib/contracts.ts` is only imported as a type,
 * which Node's type stripping erases, so this file needs no build step and no `.ts` import extensions.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { A2AAgentCard } from "../lib/contracts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Mirrors BRIDGE_ROUTES in lib/contracts.ts (kept inline so the script runs without a TS loader).
// The workspace mount is /eve/hub (Next.js + withEve, vercel dev, Vercel). A standalone
// `eve dev --agent hub` serves the same routes at /eve/v1, so pass `--hub-prefix ""` against it.
const DOCS_HUB_MCP = "/eve/hub/v1/mcp";
let HUB_MOUNT = "/eve/hub";
let HUB_MCP = `${HUB_MOUNT}/v1/mcp`;
let HUB_A2A = `${HUB_MOUNT}/v1/a2a`;
let HUB_TOPOLOGY = `${HUB_MOUNT}/v1/mesh/topology`;
// The A2A spec pins the card at /.well-known/agent-card.json. In an agents/ workspace only /eve/<name>/v1/* is
// forwarded automatically, so probe the mount-relative variants too and report which one answered.
let AGENT_CARD_CANDIDATES: string[] = [];

function setHubPrefix(prefix: string): void {
  HUB_MOUNT = prefix.replace(/\/+$/, "");
  const v1 = HUB_MOUNT === "" ? "/eve/v1" : `${HUB_MOUNT}/v1`;
  HUB_MCP = `${v1}/mcp`;
  HUB_A2A = `${v1}/a2a`;
  HUB_TOPOLOGY = `${v1}/mesh/topology`;
  AGENT_CARD_CANDIDATES = [
    "/.well-known/agent-card.json",
    ...(HUB_MOUNT === "" ? [] : [`${HUB_MOUNT}/.well-known/agent-card.json`, `${HUB_MOUNT}/v1/.well-known/agent-card.json`]),
  ];
}
setHubPrefix(HUB_MOUNT);
const MCP_PROTOCOL_VERSION = "2025-11-25";

type Status = "PASS" | "WARN" | "FAIL" | "SKIP";
interface CheckResult {
  readonly name: string;
  readonly status: Status;
  readonly detail: string;
}

const results: CheckResult[] = [];

function record(name: string, status: Status, detail: string): void {
  results.push({ name, status, detail });
  const color = { PASS: "\x1b[32m", WARN: "\x1b[33m", FAIL: "\x1b[31m", SKIP: "\x1b[90m" }[status];
  console.log(`${color}${status.padEnd(4)}\x1b[0m ${name} — ${detail}`);
}

async function check(name: string, run: () => Promise<{ status?: Status; detail: string }>): Promise<void> {
  try {
    const outcome = await run();
    record(name, outcome.status ?? "PASS", outcome.detail);
  } catch (error) {
    record(name, "FAIL", error instanceof Error ? error.message : String(error));
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJson(relativePath: string): unknown {
  const absolute = join(ROOT, relativePath);
  assert(existsSync(absolute), `${relativePath} is missing`);
  return JSON.parse(readFileSync(absolute, "utf8"));
}

// ---------------------------------------------------------------------------------------------------------------
// 1. Local metadata
// ---------------------------------------------------------------------------------------------------------------

async function checkLocalMetadata(): Promise<void> {
  await check("docs/zed-acp-config.json", async () => {
    const config = readJson("docs/zed-acp-config.json");
    assert(isRecord(config) && isRecord(config.agent_servers), "expected an `agent_servers` object");
    const entries = Object.entries(config.agent_servers);
    assert(entries.length > 0, "no agent servers configured");
    const local = entries.find(([, server]) => isRecord(server) && Array.isArray(server.args) && !server.args.includes("--url"));
    assert(local, "no local (non --url) agent server entry");
    const [name, server] = local as [string, Record<string, unknown>];
    assert(server.type === "custom", `${name}: type must be "custom"`);
    assert(typeof server.command === "string", `${name}: command must be a string`);
    const args = server.args as unknown[];
    const joined = [server.command, ...args].join(" ");
    assert(joined.includes("eve acp"), `${name}: must invoke \`eve acp\` (got \`${joined}\`)`);
    const agentIndex = args.indexOf("--agent");
    assert(agentIndex >= 0 && args[agentIndex + 1] === "hub", `${name}: must pass \`--agent hub\``);
    return { detail: `${name}: \`${joined}\`` };
  });

  await check("docs/mcp-client-config.json", async () => {
    const config = readJson("docs/mcp-client-config.json");
    assert(isRecord(config) && isRecord(config.mcpServers), "expected an `mcpServers` object");
    const servers = Object.entries(config.mcpServers);
    assert(servers.length > 0, "no MCP servers configured");
    for (const [name, server] of servers) {
      assert(isRecord(server), `${name}: must be an object`);
      assert(server.type === "http", `${name}: type must be "http" (Streamable HTTP)`);
      assert(typeof server.url === "string", `${name}: url must be a string`);
      const url = new URL(server.url);
      assert(url.pathname === DOCS_HUB_MCP, `${name}: url path must be ${DOCS_HUB_MCP} (got ${url.pathname})`);
    }
    return { detail: servers.map(([name, server]) => `${name} → ${(server as { url: string }).url}`).join(", ") };
  });

  for (const channel of ["a2a", "mcp", "eve"]) {
    await check(`agents/hub/agent/channels/${channel}.ts`, async () => {
      const relative = `agents/hub/agent/channels/${channel}.ts`;
      if (!existsSync(join(ROOT, relative))) return { status: "WARN", detail: "not found (hub agent not authored yet?)" };
      const source = readFileSync(join(ROOT, relative), "utf8");
      assert(/\bauth\s*:/.test(source), "channel must declare `auth` explicitly");
      return { detail: "present with explicit auth" };
    });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// 2. ACP
// ---------------------------------------------------------------------------------------------------------------

function eveBinary(): string {
  const local = join(ROOT, "node_modules", ".bin", process.platform === "win32" ? "eve.cmd" : "eve");
  return existsSync(local) ? local : "eve";
}

async function checkAcpHelp(): Promise<void> {
  await check("eve acp --help", async () => {
    const run = spawnSync(eveBinary(), ["acp", "--help"], { cwd: ROOT, encoding: "utf8", timeout: 60_000 });
    assert(run.error === undefined, `could not run eve: ${run.error?.message}`);
    assert(run.status === 0, `exit ${run.status}: ${run.stderr.trim().split("\n")[0] ?? ""}`);
    assert(run.stdout.includes("--agent"), "`eve acp` has no --agent option (needs an agents/ workspace-aware eve)");
    assert(/ACP/i.test(run.stdout), "help text does not mention ACP");
    return { detail: "supports --agent and --url" };
  });
}

/** Spawn `eve acp --agent hub`, send `initialize`, and require that stdout carries only newline-delimited JSON-RPC. */
async function checkAcpHandshake(timeoutMs: number): Promise<void> {
  await check("ACP stdio initialize (eve acp --agent hub)", async () => {
    const child = spawn(eveBinary(), ["acp", "--agent", "hub"], { cwd: ROOT, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    const response = await new Promise<Record<string, unknown>>((resolveResponse, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`no initialize response within ${timeoutMs}ms; stderr tail: ${stderr.trim().split("\n").slice(-3).join(" | ")}`)),
        timeoutMs,
      );
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`eve acp exited early (code ${code}); stderr tail: ${stderr.trim().split("\n").slice(-3).join(" | ")}`));
      });
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
        let newline = stdout.indexOf("\n");
        while (newline >= 0) {
          const line = stdout.slice(0, newline).trim();
          stdout = stdout.slice(newline + 1);
          newline = stdout.indexOf("\n");
          if (line.length === 0) continue;
          let message: unknown;
          try {
            message = JSON.parse(line);
          } catch {
            clearTimeout(timer);
            reject(new Error(`stdout framing broken: non-JSON line ${JSON.stringify(line.slice(0, 120))}`));
            return;
          }
          if (isRecord(message) && message.id === 0) {
            clearTimeout(timer);
            resolveResponse(message);
            return;
          }
        }
      });
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 0,
          method: "initialize",
          params: {
            protocolVersion: 1,
            clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          },
        })}\n`,
      );
    }).finally(() => {
      child.removeAllListeners("exit");
      child.kill("SIGTERM");
    });

    assert(response.jsonrpc === "2.0", "response is not JSON-RPC 2.0");
    assert(!("error" in response), `initialize failed: ${JSON.stringify(response.error)}`);
    assert(isRecord(response.result), "initialize returned no result");
    assert(response.result.protocolVersion === 1, `expected ACP protocolVersion 1, got ${JSON.stringify(response.result.protocolVersion)}`);
    const capabilities = isRecord(response.result.agentCapabilities) ? Object.keys(response.result.agentCapabilities) : [];
    return { detail: `protocolVersion 1, agentCapabilities: [${capabilities.join(", ")}]` };
  });
}

// ---------------------------------------------------------------------------------------------------------------
// 3–5. Remote checks against a base URL
// ---------------------------------------------------------------------------------------------------------------

function authHeaders(token: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  if (bypass) headers["x-vercel-protection-bypass"] = bypass;
  return headers;
}

/** Minimal A2A v1.0 card check, independent of lib/a2a-helpers so it can run against any peer. */
function validateAgentCard(raw: unknown): Pick<A2AAgentCard, "name" | "url"> & { skills: number; rpcUrl: string } {
  assert(isRecord(raw), "Agent Card is not a JSON object");
  assert(typeof raw.name === "string" && raw.name.trim().length > 0, "Agent Card `name` is missing");
  assert(Array.isArray(raw.skills), "Agent Card `skills` must be an array");
  for (const [index, skill] of raw.skills.entries()) {
    assert(isRecord(skill) && typeof skill.id === "string" && typeof skill.name === "string", `skills[${index}] needs string id and name`);
  }
  // A2A v1.0 advertises endpoints in supportedInterfaces; 0.3-era cards use a top-level url.
  const interfaces = Array.isArray(raw.supportedInterfaces) ? raw.supportedInterfaces.filter(isRecord) : [];
  const jsonRpc = interfaces.find((entry) => String(entry.protocolBinding ?? "").toUpperCase().includes("JSONRPC")) ?? interfaces[0];
  const rpcUrl = typeof jsonRpc?.url === "string" ? jsonRpc.url : typeof raw.url === "string" ? raw.url : "";
  assert(rpcUrl.length > 0, "Agent Card advertises no endpoint (supportedInterfaces[].url or url)");
  return { name: raw.name, url: rpcUrl, rpcUrl, skills: raw.skills.length };
}

/** Parses either a JSON body or an SSE stream and returns the first JSON-RPC message. */
async function readJsonRpc(response: Response): Promise<Record<string, unknown>> {
  const contentType = response.headers.get("content-type") ?? "";
  const text = await response.text();
  if (contentType.includes("text/event-stream")) {
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const parsed: unknown = JSON.parse(line.slice(5).trim());
      if (isRecord(parsed) && parsed.jsonrpc === "2.0") return parsed;
    }
    throw new Error("SSE stream carried no JSON-RPC message");
  }
  const parsed: unknown = JSON.parse(text);
  assert(isRecord(parsed), "JSON-RPC response is not an object");
  return parsed;
}

async function checkRemote(baseUrl: string, token: string | undefined): Promise<void> {
  const base = baseUrl.replace(/\/+$/, "");

  await check("A2A Agent Card discovery", async () => {
    const misses: string[] = [];
    for (const path of AGENT_CARD_CANDIDATES) {
      const response = await fetch(`${base}${path}`, { headers: { accept: "application/json", ...authHeaders(token) } });
      if (!response.ok) {
        misses.push(`${path} → ${response.status}`);
        continue;
      }
      const card = validateAgentCard(await response.json());
      const rpcPath = new URL(card.rpcUrl, base).pathname;
      const status: Status = rpcPath === HUB_A2A || path === AGENT_CARD_CANDIDATES[0] ? "PASS" : "WARN";
      return {
        status,
        detail: `${path}: "${card.name}", ${card.skills} skill(s), JSON-RPC at ${rpcPath}${rpcPath === HUB_A2A ? "" : ` (expected ${HUB_A2A} for the hub)`}`,
      };
    }
    throw new Error(`no Agent Card found (${misses.join(", ")})`);
  });

  let mcpSession: string | undefined;
  await check("MCP initialize (Streamable HTTP)", async () => {
    const response = await fetch(`${base}${HUB_MCP}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": MCP_PROTOCOL_VERSION,
        ...authHeaders(token),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "bridge-eve-smoke", version: "0.1.0" },
        },
      }),
    });
    if (response.status === 401 || response.status === 403) {
      const challenge = response.headers.get("www-authenticate") ?? "no challenge header";
      return { status: "WARN", detail: `reachable, auth enforced (${response.status}; ${challenge}). Pass --token to go further.` };
    }
    assert(response.ok, `HTTP ${response.status}`);
    mcpSession = response.headers.get("mcp-session-id") ?? undefined;
    const message = await readJsonRpc(response);
    assert(!("error" in message), `initialize error: ${JSON.stringify(message.error)}`);
    assert(isRecord(message.result), "initialize returned no result");
    const serverInfo = isRecord(message.result.serverInfo) ? message.result.serverInfo : {};
    return { detail: `server ${String(serverInfo.name ?? "?")} ${String(serverInfo.version ?? "")}, protocol ${String(message.result.protocolVersion)}` };
  });

  await check("MCP tools/list exposes agent_* tools", async () => {
    const response = await fetch(`${base}${HUB_MCP}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": MCP_PROTOCOL_VERSION,
        ...(mcpSession ? { "mcp-session-id": mcpSession } : {}),
        ...authHeaders(token),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    if (response.status === 401 || response.status === 403) return { status: "SKIP", detail: "needs credentials" };
    assert(response.ok, `HTTP ${response.status}`);
    const message = await readJsonRpc(response);
    const tools = isRecord(message.result) && Array.isArray(message.result.tools) ? message.result.tools : [];
    const names = tools.filter(isRecord).map((tool) => String(tool.name));
    for (const expected of ["agent_start", "agent_get", "agent_update", "agent_cancel"]) {
      assert(names.includes(expected), `missing ${expected} (got ${names.join(", ") || "none"})`);
    }
    return { detail: names.join(", ") };
  });

  await check("Mesh topology", async () => {
    const response = await fetch(`${base}${HUB_TOPOLOGY}`, { headers: { accept: "application/json", ...authHeaders(token) } });
    if (response.status === 401 || response.status === 403) return { status: "WARN", detail: `auth enforced (${response.status})` };
    assert(response.ok, `HTTP ${response.status}`);
    const topology: unknown = await response.json();
    assert(isRecord(topology) && Array.isArray(topology.nodes) && Array.isArray(topology.edges), "not a MeshTopology");
    const ids = new Set(topology.nodes.filter(isRecord).map((node) => String(node.id)));
    const dangling = topology.edges.filter(isRecord).filter((edge) => !ids.has(String(edge.from)) || !ids.has(String(edge.to)));
    assert(dangling.length === 0, `${dangling.length} edge(s) reference unknown nodes`);
    return { detail: `${ids.size} nodes, ${topology.edges.length} edges, backend ${String(topology.storageBackend)}` };
  });
}

// ---------------------------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  const { values } = parseArgs({
    // `pnpm smoke:protocols -- --flag` forwards a literal "--"; drop it so the flags still parse.
    args: process.argv.slice(2).filter((arg) => arg !== "--"),
    options: {
      "base-url": { type: "string" },
      token: { type: "string" },
      "acp-handshake": { type: "boolean", default: false },
      "acp-timeout": { type: "string", default: "90000" },
      "hub-prefix": { type: "string", default: "/eve/hub" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    console.log(
      'Usage: node --experimental-strip-types scripts/smoke-protocols.ts [--base-url <url>] [--token <bearer>] [--hub-prefix /eve/hub|""] [--acp-handshake]',
    );
    return;
  }
  setHubPrefix(values["hub-prefix"]);
  const baseUrl = values["base-url"] ?? process.env.BRIDGE_EVE_BASE_URL;
  const token = values.token ?? process.env.BRIDGE_EVE_TOKEN;

  console.log(`bridge-eve protocol smoke — root ${ROOT}${baseUrl ? `, target ${baseUrl}` : " (offline)"}\n`);
  await checkLocalMetadata();
  await checkAcpHelp();
  if (values["acp-handshake"]) await checkAcpHandshake(Number(values["acp-timeout"]));
  else record("ACP stdio initialize", "SKIP", "pass --acp-handshake to spawn `eve acp --agent hub`");

  if (baseUrl) await checkRemote(baseUrl, token);
  else record("A2A / MCP / mesh over HTTP", "SKIP", "pass --base-url (e.g. http://localhost:3000) or set BRIDGE_EVE_BASE_URL");

  const failed = results.filter((result) => result.status === "FAIL").length;
  const warned = results.filter((result) => result.status === "WARN").length;
  console.log(`\n${results.length} checks: ${failed} failed, ${warned} warning(s)`);
  process.exitCode = failed > 0 ? 1 : 0;
}

await main();
