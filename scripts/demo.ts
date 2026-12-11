/**
 * `pnpm demo`: the whole studio offline, in one command. `pnpm live`: the same studio on real
 * models (`--live`).
 *
 *   1. Starts the demo external A2A peer (`lib/demo/peer.ts`) on its own port, a different origin
 *      from the hub, as a real external agent would be.
 *   2. Starts `next dev`. Offline, with `BRIDGE_MOCK_MODEL=1`, so the hub, analyst, and verifier run
 *      on the scripted models in `lib/demo/responders.ts`: no AI Gateway key, no Blob token. Live,
 *      without it, so they run on AI Gateway, or on Anthropic directly when `ANTHROPIC_API_KEY` is
 *      the only credential (see `lib/models.ts`). Live mode reads `.env.local` and `.env` first.
 *   3. Waits for the hub, then registers the peer through the hub's own mesh API (a real Agent
 *      Card probe), so the mesh shows an external node and `a2a_<slug>` exists on the next turn.
 *
 * The mesh lives in `.data/demo/` (`.data/live/` live) and starts empty on every run; pass
 * `--keep` to keep it.
 *
 *   pnpm demo [--port 3104] [--peer-port 3105] [--keep]
 *   pnpm live [--port 3104] [--peer-port 3105] [--keep]
 *
 * Runtime imports stay inside `node:` builtins and `lib/demo/peer.ts`, which has no imports itself,
 * so Node's type stripping runs this file without a build step.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createConnection } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createDemoPeerHandler, DEMO_PERSONAS } from "../lib/demo/peer.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const { values: args } = parseArgs({
  options: {
    port: { type: "string", default: process.env.PORT ?? "3104" },
    "peer-port": { type: "string", default: process.env.BRIDGE_DEMO_PEER_PORT ?? "3105" },
    keep: { type: "boolean", default: false },
    live: { type: "boolean", default: false },
  },
});

const live = args.live;

const port = Number(args.port);
const peerPort = Number(args["peer-port"]);
const origin = `http://127.0.0.1:${port}`;
const peerOrigin = `http://127.0.0.1:${peerPort}`;
const dataDir = join(ROOT, ".data", live ? "live" : "demo");
const tag = live ? "live" : "demo";

const log = (line: string) => console.log(`\x1b[36m[${tag}]\x1b[0m ${line}`);

/** Model credentials live mode can run on; `lib/models.ts` decides between them. */
const MODEL_CREDENTIALS = ["AI_GATEWAY_API_KEY", "VERCEL_OIDC_TOKEN", "ANTHROPIC_API_KEY"] as const;

/**
 * Loads the env files `next dev` would, in its order, so this script can check for a model
 * credential before starting anything. Variables already in the environment win, as in Next.
 */
function loadEnvFiles(): void {
  for (const name of [".env.development.local", ".env.local", ".env.development", ".env"]) {
    const file = join(ROOT, name);
    if (existsSync(file)) process.loadEnvFile(file);
  }
}

function portInUse(target: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = createConnection({ host: "127.0.0.1", port: target });
    socket.once("connect", () => {
      socket.destroy();
      done(true);
    });
    socket.once("error", () => done(false));
  });
}

/** Bridges `node:http` to the peer's web-standard handler. */
function servePeer(): Promise<Server> {
  const handle = createDemoPeerHandler({
    origin: peerOrigin,
    onEvent: (event) => {
      const persona = DEMO_PERSONAS.find((p) => p.id === event.persona)?.name ?? event.persona;
      console.log(
        `\x1b[35m[demo-peer]\x1b[0m ${event.method} → ${persona}` +
          (event.method === "SendMessage" ? ` (${event.messageChars} chars, task ${event.taskId})` : ""),
      );
    },
  });
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (typeof value === "string") headers.set(key, value);
        else if (Array.isArray(value)) headers.set(key, value.join(", "));
      }
      const request = new Request(new URL(req.url ?? "/", peerOrigin), {
        method: req.method,
        headers,
        ...(body !== undefined && req.method !== "GET" && req.method !== "HEAD" && { body }),
      });
      const response = await handle(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
  });
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(peerPort, "127.0.0.1", () => done(server));
  });
}

async function waitFor(url: string, timeoutMs: number, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`next dev exited with code ${child.exitCode}`);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((done) => setTimeout(done, 500));
  }
  throw new Error(`${url} did not answer within ${timeoutMs / 1000}s`);
}

async function registerPeer(url: string): Promise<void> {
  const response = await fetch(`${origin}/eve/hub/v1/mesh/peers`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url }),
  });
  const body = (await response.json()) as { ok: boolean; error?: string; peer?: { name: string; generatedToolName: string } };
  if (!response.ok || !body.ok) throw new Error(`registering ${url} failed (${response.status}): ${body.error ?? "unknown error"}`);
  log(`registered ${body.peer?.name} as ${body.peer?.generatedToolName}`);
}

async function main(): Promise<void> {
  if (live) {
    loadEnvFiles();
    if (!MODEL_CREDENTIALS.some((name) => process.env[name]?.trim())) {
      console.error(
        "pnpm live needs a model credential: ANTHROPIC_API_KEY, or AI_GATEWAY_API_KEY / VERCEL_OIDC_TOKEN, in the environment or .env.local.",
      );
      process.exit(1);
    }
  }

  for (const [label, target] of [
    ["studio", port],
    ["demo peer", peerPort],
  ] as const) {
    if (await portInUse(target)) {
      console.error(`Port ${target} (${label}) is already in use. Stop whatever is listening there, or pass --port / --peer-port.`);
      process.exit(1);
    }
  }

  if (!args.keep) rmSync(dataDir, { recursive: true, force: true });
  mkdirSync(dataDir, { recursive: true });

  const peer = await servePeer();
  log(`demo A2A peer on ${peerOrigin} (Agent Card at /.well-known/agent-card.json)`);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    BRIDGE_MOCK_MODEL: live ? "" : "1",
    // Keep `next dev` from writing its agent rules into AGENTS.md (see next.config.ts).
    BRIDGE_STUDIO_SCRIPT: "1",
    PORT: String(port),
    BRIDGE_DATA_DIR: dataDir,
    BRIDGE_PUBLIC_ORIGIN: origin,
    // The demo never needs a container; skip eve's Docker/Podman probe.
    EVE_DOCKER_PATH: process.env.EVE_DOCKER_PATH ?? "/nonexistent/docker",
    // Keep the demo mesh local even when a Blob token is in the environment or .env files.
    BLOB_READ_WRITE_TOKEN: "",
    NEXT_TELEMETRY_DISABLED: "1",
  };
  const next = spawn(join(ROOT, "node_modules", ".bin", "next"), ["dev", "--port", String(port)], {
    cwd: ROOT,
    env,
    stdio: "inherit",
    detached: true,
  });

  let stopping = false;
  const stop = (code = 0) => {
    if (stopping) return;
    stopping = true;
    log("stopping");
    peer.close();
    if (next.exitCode === null && next.pid !== undefined) {
      try {
        process.kill(-next.pid, "SIGTERM"); // the whole group: next dev and the eve dev servers it started
      } catch {
        next.kill("SIGTERM");
      }
    }
    setTimeout(() => process.exit(code), 1_500).unref();
  };
  process.on("SIGINT", () => stop(0));
  process.on("SIGTERM", () => stop(0));
  next.on("exit", (code) => {
    if (!stopping) {
      log(`next dev exited (${code ?? "signal"})`);
      stop(code ?? 1);
    }
  });

  try {
    log("waiting for the hub, analyst, and verifier to compile");
    await waitFor(`${origin}/eve/hub/v1/health`, 180_000, next);
    await Promise.all(
      ["analyst", "verifier"].map((name) => waitFor(`${origin}/eve/${name}/v1/health`, 180_000, next)),
    );
    await registerPeer(peerOrigin);
    await waitFor(origin, 180_000, next); // compile the studio page before anyone opens it
  } catch (error) {
    console.error(`\n[${tag}] setup failed: ${error instanceof Error ? error.message : String(error)}`);
    stop(1);
    return;
  }

  const research = DEMO_PERSONAS.find((p) => p.id === "research")!;
  const models = live ? await liveModelsLine() : "scripted offline models (BRIDGE_MOCK_MODEL=1); no AI Gateway key needed";
  console.log(
    [
      "",
      `\x1b[1mbridge-eve ${live ? "live studio" : "offline demo"} is ready:\x1b[0m  http://localhost:${port}`,
      "",
      `  Models     ${models}`,
      `  Mesh data  ${dataDir} (reset on each run; --keep to keep)`,
      `  Peer       Northwind FX Risk Desk at ${peerOrigin} (registered)`,
      `  Register   ${peerOrigin}${research.cardPath} in the Peers panel to add ${research.name}`,
      `  Protocols  pnpm smoke:protocols --base-url ${origin}`,
      "",
      `  Walkthrough: README.md → ${live ? "Run against Claude with an Anthropic key" : "Offline demo"}. Ctrl-C stops everything.`,
      "",
    ].join("\n"),
  );
}

/** What the running hub reports it is on, so the banner can't disagree with the studio. */
async function liveModelsLine(): Promise<string> {
  try {
    const topology = (await (await fetch(`${origin}/eve/hub/v1/mesh/topology`)).json()) as { hubModel?: string; hubModelId?: string };
    if (topology.hubModel === "anthropic") {
      return `Anthropic API directly (hub ${topology.hubModelId}; analyst and verifier on their Anthropic models)`;
    }
    return "AI Gateway (hub auto(), analyst and verifier on their Gateway models)";
  } catch {
    return "real models (see lib/models.ts)";
  }
}

void main();
