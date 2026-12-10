# bridge-eve

**A cross-protocol federation hub for eve agents.** One `hub` agent takes work from the web dashboard, from Zed over **ACP**, and from Claude Code or Cursor over **MCP**. It fans that work out to two workspace specialists (`analyst`, `verifier`) and to any external **A2A v1.0** agent you register at runtime. The hub plans multi-agent work as one **Code Mode** program. A person approves (`ctx.ask`) every hand-off that leaves the workspace, and the **Protocol Mesh** UI shows each JSON-RPC hop as it happens.

Built on [eve](https://www.npmjs.com/package/eve) 1.10, [Effect](https://effect.website) 4 (`effect@4.2.1`), and Vercel: Functions, Workflow, Blob, AI Gateway, OIDC, and Agent Runs.

---

## Architecture

```mermaid
flowchart LR
  subgraph Clients["Clients"]
    WEB["Web dashboard<br/>(Next.js · Protocol Mesh UI)"]
    ZED["Zed<br/>ACP v1 over stdio<br/><code>eve acp --agent hub</code>"]
    MCPC["Claude Code / Cursor<br/>MCP Streamable HTTP<br/><code>/eve/hub/v1/mcp</code>"]
    A2AC["Other agents<br/>A2A v1.0 JSON-RPC<br/><code>/eve/hub/v1/a2a</code>"]
  end

  subgraph Vercel["One Vercel project · agents/ workspace (withEve)"]
    HUB["<b>hub</b><br/>auto() via AI Gateway<br/>Code Mode <code>workflow</code><br/><code>defineDynamic</code> → a2a_&lt;slug&gt; tools<br/><code>governed_federation</code> (ctx.ask)"]
    AN["<b>analyst</b><br/>just-bash · Python + JS"]
    VE["<b>verifier</b><br/>policy_check"]
    MESH[("Mesh store<br/>Vercel Blob<br/>(local .data fallback)")]
    WF[["Vercel Workflow<br/>durable runs · parked approvals"]]
  end

  subgraph External["External A2A v1.0 peers (registered at runtime)"]
    P1["Peer A<br/>/.well-known/agent-card.json"]
    P2["Peer B"]
  end

  WEB -- "eve HTTP + /mesh/*" --> HUB
  ZED -- ACP --> HUB
  MCPC -- MCP --> HUB
  A2AC -- A2A --> HUB

  HUB -- "defineWorkspaceAgent<br/>Vercel OIDC · forwardPrincipal" --> AN
  HUB -- "defineWorkspaceAgent<br/>Vercel OIDC · forwardPrincipal" --> VE
  HUB -- "SendMessage after ctx.ask approval<br/>(principal not forwarded)" --> P1
  HUB -. "Agent Card discovery" .-> P2

  HUB <--> MESH
  HUB <--> WF
```

How one request flows:

1. **Ingress.** The same hub session API serves every surface: eve HTTP for the web, `eve acp` for Zed, `mcpChannel` for MCP clients, and `a2aChannel` for A2A callers. Every channel declares `auth` explicitly, with `vercelOidc()` in production and `localDev()` on loopback.
2. **Plan.** `auto()` routes each turn through AI Gateway, sending simple routing to `openai/gpt-6-luna` and multi-hop plans to `anthropic/claude-opus-5.5`. For multi-agent work the model writes one **Code Mode** program, `workflow({ js })`, that calls `tools.analyst` and `tools.verifier` in parallel inside QuickJS. Only the compact result returns to the model context.
3. **Workspace hops.** `analyst` and `verifier` are `defineWorkspaceAgent` peers. On Vercel they are called with the hub's OIDC token and `forwardPrincipal: true`, so they act as the original caller. Their `trustedForwarders` policy admits only the hub.
4. **Dynamic federation.** `POST /eve/hub/v1/mesh/peers` with any A2A URL fetches the peer's Agent Card, normalizes it with Effect `Schema` (`normalizeAgentCardEffect`), and stores it in Vercel Blob. On the next turn, `defineDynamic` gives the hub a typed `a2a_<slug>` tool for that peer. No redeploy is needed.
5. **Governance.** Anything that carries internal data goes through `governed_federation`, a durable `"use workflow"` tool. It records an `awaiting_approval` envelope and parks on `ctx.ask` with zero compute while waiting. It sends the A2A v1.0 `SendMessage` only after a person approves. A denial is recorded too, and nothing leaves the workspace. External peers never receive the caller's identity.
6. **Observability.** Hooks and instrumentation append a `ProtocolEnvelope` to the mesh store for each hop. The Protocol Mesh UI renders them over `GET /eve/hub/v1/mesh/{topology,envelopes}`.

---

## Effect v4 architecture

The shared libraries, agent tools, channel, hook, and dashboard hook are written with Effect 4 (`effect@4.2.1`). There is no `zod`: every tool input and wire contract is an Effect `Schema`.

| Effect primitive | Where | What it does |
| --- | --- | --- |
| **`Schema`** | `lib/contracts.ts` | One schema per contract (`ProtocolKindSchema`, `A2AAgentSkillSchema`, `A2AAgentCardSchema`, `RegisteredPeerSchema`, `ProtocolEnvelopeSchema`, `TopologyNodeSchema`, `TopologyEdgeSchema`, `MeshTopologySchema`, and the `/mesh/*` request and response DTOs), with each TS type inferred from its schema. The module imports only `effect`, so Client Components and the server share the same schemas |
| **`toEveSchema`** | `lib/effect-schema.ts` | `Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(schema))`: eve validates tool input through Standard Schema and shows the model the derived JSON Schema. Used by `a2a_<slug>` tools, `governed_federation`, and `policy_check` (`withDecodingDefaultKey` defaults, `Schema.Finite`/`Schema.Int` numbers, `isMinLength`/`isMaxLength` bounds) |
| **`Data.TaggedError`** | `lib/errors.ts` | `AgentCardDecodeError`, `PeerNotFoundError`, `PeerUnreachableError`, `A2ARpcError`, `PolicyRejectedError`, `MeshStorageError`. Promise facades still throw `AgentCardError` / `A2ACallError` for existing callers |
| **`effect/http` `HttpClient`** | `lib/a2a-helpers.ts`, `channels/mesh.ts` | `sendA2AMessageEffect` posts the JSON-RPC `SendMessage` through whatever `HttpClient` is in context: `FetchHttpClient.layer` in production, a mock layer in tests. Agent Card probes use the same client. The module has no `node:*` imports |
| **`Schedule` + `Effect.retry` / `Effect.timeout`** | `lib/a2a-helpers.ts`, `lib/mesh-store.ts` | A2A sends: a 15 s per-attempt timeout, and two retries (`Schedule.exponential("200 millis")` ∩ `Schedule.recurs(2)`) only for refused connections and 429/502/503/504, so a peer is never sent the same message twice after a timeout. Blob reads and writes: `Schedule.exponential("100 millis")` ∩ `Schedule.recurs(2)` |
| **`Context.Service` + `Layer`** | `lib/mesh-store.ts` | `DocumentBackendService` (`VercelBlobMeshBackendLive` or `LocalFsMeshBackendLive`) under `MeshStoreService` (`MeshStoreLive`), assembled by `MeshStoreLayer(kind)` |
| **`Config` / `Redacted`** | `lib/mesh-store.ts`, `agents/hub/agent/lib/workspace-transport.ts` | `Config.Redacted("BLOB_READ_WRITE_TOKEN")` picks the backend and is unwrapped only at the Blob SDK call. Workspace transport URLs come from `Config`. `lib/config.ts` (`withCurrentEnv`) reads the environment fresh on each lookup, because Effect's default provider keeps the first snapshot for the life of the process |
| **`Semaphore`** | `lib/mesh-store.ts` | One permit per document serializes read-modify-write cycles. The local backend also locks each file while it writes to a temp file and `rename`s it into place |
| **`Graph.directed`** | `lib/mesh-store.ts` | `buildTopologyGraph()` models clients → hub → peers as a directed graph. Edges with an unknown endpoint are dropped and reported. `reachableFrom()` / `delegationTargets()` answer reachability with `Graph.bfs`. `getTopology()` emits nodes and edges from the graph |
| **`ManagedRuntime`** | `lib/mesh-store.ts` | `createMeshStore()` / `meshStore()` keep their Promise API: each wraps one `ManagedRuntime` over `MeshStoreLayer` |
| **`Effect.withSpan`** | everywhere | `bridge.a2a.sendMessage`, `bridge.blob.read`/`write`, `bridge.local.*`, `bridge.mesh.*`, `bridge.hub.dynamicA2A`, `bridge.governed.*`, `bridge.verifier.policyCheck`, `bridge.hook.recordEnvelope` |
| **`Match`** | `lib/a2a-helpers.ts`, `hooks/envelope-capture.ts` | Exhaustive retry classification over the tagged send errors; mapping a channel kind to its inbound protocol |

**Runtime boundaries.**

- The `"use workflow"` driver in `governed_federation.ts` stays deterministic. It never runs an Effect or imports `node:*`. Each `"use step"` function dynamically imports `effect`, `lib/mesh-store`, and `lib/a2a-helpers`, then runs its Effect program, so the workflow bundle never contains Node-only code.
- The delegate step turns every failure into a value, so a failed send never makes the workflow retry the step (a retry could deliver the approved message twice).
- `app/_components/use-mesh.ts` decodes every `/mesh/*` response with the same `Schema` the hub encodes with. A skewed payload shows up as a readable error, not a broken render.

---

## Vercel platform services

| Service | What bridge-eve uses it for | Where |
| --- | --- | --- |
| **Vercel Functions** (eve services via `withEve`) | Each workspace member is an independently built service mounted at `/eve/<name>/v1/*` beside the Next.js app | `next.config.ts`, `agents/*/agent/` |
| **Vercel Workflow** | Durable sessions. `governed_federation` parks on `ctx.ask` across restarts and redeploys, and Code Mode programs resume after approvals | `agents/hub/agent/tools/governed_federation.ts`, `tools/workflow.ts` |
| **AI Gateway** | `auto()` model routing (`typesafe-ai/jev`) across OpenAI and Anthropic with a Sonnet fallback. Specialists use fixed Gateway models | `agents/*/agent/agent.ts` |
| **Vercel OIDC** | Channel auth (`vercelOidc()`), hub → specialist workspace transport, and pinned forwarder trust (`BRIDGE_HUB_OIDC_SUBJECT`) | `channels/*.ts`, `agents/*/agent/lib/trust-hub.ts` |
| **Vercel Blob** | Mesh registry (peers, envelopes, topology) when `BLOB_READ_WRITE_TOKEN` is set (`VercelBlobMeshBackendLive`: `Config.Redacted` token, private blobs, retried and traced). Falls back to `.data/bridge-eve/` locally (`LocalFsMeshBackendLive`) | `lib/mesh-store.ts` |
| **Observability → Agent Runs** | Traces of every hub, analyst, and verifier session, plus custom federation spans | `agents/hub/agent/instrumentation/federation.ts` |
| **Deployment Protection** | Bypass for automation (`VERCEL_AUTOMATION_BYPASS_SECRET`) for `eve acp --url`, `eve eval --url`, and the smoke script | `docs/`, `scripts/smoke-protocols.ts` |

The analyst's sandbox is `just-bash` (WebAssembly Python and QuickJS, no network), so specialist math needs no container or Vercel Sandbox.

---

## Protocol surfaces

| Protocol | Who calls | Endpoint | Client config |
| --- | --- | --- | --- |
| eve HTTP | Web dashboard, SDK | `/eve/hub/v1/session…` | — |
| **ACP v1** (stdio) | Zed and other ACP editors | `pnpm exec eve acp --agent hub` | [`docs/zed-acp-config.json`](docs/zed-acp-config.json) |
| **MCP** (Streamable HTTP, `2025-11-25` / `2026-07-28`) | Claude Code, Cursor | `/eve/hub/v1/mcp`: `agent_start`, `agent_get`, `agent_update`, `agent_cancel` | [`docs/mcp-client-config.json`](docs/mcp-client-config.json) |
| **A2A v1.0** (JSON-RPC) | Other agents | `/eve/hub/v1/a2a` + Agent Card | — |
| Mesh API | Dashboard, scripts | `GET/POST/DELETE /eve/hub/v1/mesh/peers`, `GET …/mesh/topology`, `GET …/mesh/envelopes` | — |

Zed: open this repository root as the workspace, then add the `agent_servers` entry from `docs/zed-acp-config.json` under **Agent Settings → External Agents**. Turn off Zed project MCP servers for this agent, because eve rejects client-provided MCP servers. ACP gives the agent no access to your editor's files or terminal.

> **Agent Card path on Vercel.** The A2A spec fixes the card at `/.well-known/agent-card.json`. `withEve` forwards only `/eve/<name>/v1/*` automatically, so in a workspace deployment route the card to the hub service explicitly, or register peers by their `/eve/<name>/…` URL. `agentCardCandidates()` in `lib/a2a-helpers.ts` probes both, and `scripts/smoke-protocols.ts` reports which path answered.

---

## Local quickstart

Requires Node 26 and pnpm.

```bash
pnpm install
vercel link && vercel env pull     # optional: AI Gateway + Blob + OIDC from your project

pnpm dev                           # Next.js + every workspace agent at http://localhost:3000
#   dashboard           http://localhost:3000
#   hub MCP             http://localhost:3000/eve/hub/v1/mcp
#   hub A2A             http://localhost:3000/eve/hub/v1/a2a

pnpm dev:hub                       # or: one agent with the eve terminal UI
vercel dev --local                 # or: the full Vercel service graph (credential-less workspace transport)
```

Register an external A2A peer:

```bash
curl -X POST http://localhost:3000/eve/hub/v1/mesh/peers \
  -H 'content-type: application/json' \
  -d '{ "url": "https://peer.example.com" }'
curl http://localhost:3000/eve/hub/v1/mesh/topology | jq '.nodes[] | {id, kind, status}'
```

### Offline demo

One command runs the whole studio with no AI Gateway key, no Vercel link, and no network:

```bash
pnpm demo        # then open http://localhost:3104
```

`pnpm demo` sets `BRIDGE_MOCK_MODEL=1`, which swaps the hub, analyst, and verifier models for scripted offline ones (`lib/demo/`). Everything else is real: the analyst runs Python in its just-bash sandbox, the verifier calls `policy_check`, the hub parks on `ctx.ask`, and an approved hand-off sends an A2A v1.0 `SendMessage` over HTTP. The script also starts a local A2A peer, **Northwind FX Risk Desk**, on `http://127.0.0.1:3105`, and registers it. Mesh data lives in `.data/demo/` and is wiped on each start; pass `--keep` to keep it, or `--port` / `--peer-port` to move the servers. Without the flag, the models are unchanged.

Walkthrough (the first start compiles for about a minute; wait for `bridge-eve offline demo is ready`):

1. Open **http://localhost:3104**. The mesh shows four client lanes, the **Federation hub** labelled *offline demo model*, **analyst** and **verifier**, the registered **Northwind FX Risk Desk**, and the sample card, which is unreachable by design.
2. In the hub chat, click the quick prompt **Run parallel analysis and compliance audit**. analyst and verifier light up together, and the reply opens with **Reconciled report**: EUR 1,250,000 exposure, 1-month VaR EUR 48,670, verifier *allow (risk 0)*.
3. Click **Governed cross-boundary delegation** (or **Run a governed delegation** on the mesh). The run parks, and the mesh shows **Approve external delegation** with the peer's URL, the reason, *Verifier review, risk 0.15*, and **Read the N-char message**. Press **Y** (**Delegate**). The callout reads *Delegated to Northwind FX Risk Desk*, the chat shows **Merged answer** with an `NW-…` hedge quote, and the terminal logs `[demo-peer] SendMessage → Northwind FX Risk Desk`.
4. Run the governed prompt again and press **N** (**Keep in workspace**). The callout reads *Kept in workspace. Nothing left.*, the chat says **Kept in the workspace**, the envelope log records *Delegation to Northwind FX Risk Desk not sent: denied.*, and the peer logs nothing.
5. In the envelope log, press **1**–**5** to filter by protocol (All, A2A, MCP, ACP, Remote-Eve), **J**/**K** to move through hops and **Esc** to clear the selection, and click **Pause**, then **Resume**, to hold new hops.
6. Click **Discover registered A2A capabilities**. The reply lists each peer's `a2a_<slug>` tool and skills.
7. Click **Connect a client**. The **Zed over ACP**, **MCP clients**, and **A2A Agent Card** tabs show snippets for this server; **Copy URL** copies, **Esc** closes.
8. In the Peers panel, paste `http://127.0.0.1:3105/research/agent-card.json` into **Register an external A2A peer** and click **Register peer**. *Contoso Market Research* joins the mesh as `a2a_contoso_market_research`. Click **Remove peer**, then **Confirm removing …**, to remove it.
9. In a second terminal, `pnpm smoke:protocols --base-url http://localhost:3104` checks Agent Card discovery, MCP, and the topology against the running demo.

Ctrl-C stops the app and the peer. Don't run `pnpm smoke:protocols --acp-handshake` while the demo runs: it starts its own `eve dev`, which refuses to share the app. `eve acp --url http://localhost:3104/eve/hub` reaches the hub over the eve HTTP channel, so its turns land in the Web lane.

### Run against Claude with an Anthropic key

With no AI Gateway key, the studio can call Anthropic directly. Put the key in `.env.local` (gitignored):

```bash
echo 'ANTHROPIC_API_KEY=sk-ant-…' >> .env.local
pnpm live        # then open http://localhost:3104
```

`pnpm live` is `pnpm demo` on real models: the same local A2A peer (**Northwind FX Risk Desk** on `http://127.0.0.1:3105`, registered at startup), with mesh data in `.data/live/`. It reads `.env.local` and `.env`, and refuses to start without a model credential. `lib/models.ts` picks the backend for all three agents:

| Set | Hub | analyst | verifier |
| --- | --- | --- | --- |
| `BRIDGE_MOCK_MODEL=1` | offline script | offline script | offline script |
| `AI_GATEWAY_API_KEY` or `VERCEL_OIDC_TOKEN` | `auto()` via AI Gateway | `anthropic/claude-sonnet-5.5` | `openai/gpt-6-luna` |
| only `ANTHROPIC_API_KEY` | `claude-opus-5-5` | `claude-sonnet-5-5` | `claude-sonnet-5-5` |

Override one agent's Anthropic model with `BRIDGE_ANTHROPIC_HUB_MODEL`, `BRIDGE_ANTHROPIC_ANALYST_MODEL`, or `BRIDGE_ANTHROPIC_VERIFIER_MODEL`. Compaction summarizes with each agent's own model, and Code Mode programs reach the specialists on theirs, so nothing else calls AI Gateway. The hub node on the mesh reads *claude-opus-5-5 via Anthropic API*.

The offline walkthrough above works the same way, with Claude deciding: the parallel prompt runs analyst ∥ verifier in one Code Mode program, and the governed prompt parks on `ctx.ask` through `governed_federation` until you press **Y** (one A2A `SendMessage` to the peer, then a merged answer) or **N** (nothing sent). Replies, verifier findings, and risk scores vary from run to run, and each prompt costs a few model calls.

### Tests, evals, and protocol smoke

| Command | What it checks | Needs keys? |
| --- | --- | --- |
| `pnpm typecheck` | `tsc --noEmit` (TypeScript 7) across app, lib, agents, scripts, and tests | No |
| `pnpm test` | Vitest with `@effect/vitest` (`it.effect` / `it.live`): Agent Card normalization (Effect `Schema`, tagged errors), slug and tool-name rules, the A2A `SendMessage` envelope through a mocked `HttpClient` layer (retry, no-retry, and timeout classification), Schema contracts and the `toEveSchema` bridge, `MeshStoreService` over local, in-memory, and failing `DocumentBackendService` layers, `Semaphore`-guarded concurrent writes, the `Graph.directed` topology, and the offline demo (scripted hub plans against the real `policy_check`, the analyst's Python in just-bash, and the demo A2A peer through the hub's A2A client) | No |
| `pnpm build` / `pnpm run build:eve` | `next build` for the dashboard and workspace mounts; `eve build` for hub, analyst, and verifier | No |
| `pnpm exec eve info --agent <hub\|analyst\|verifier>` | Discovery diagnostics and compiled tool schemas for one agent | No |
| `pnpm exec eve eval --agent hub` | Hub evals (below). Starts its own local hub server | No |
| `pnpm smoke:protocols` | Client configs, `eve acp --help`, hub channel declarations | No |
| `pnpm smoke:protocols --acp-handshake` | Spawns `eve acp --agent hub` and checks the ACP `initialize` reply and stdout framing | No |
| `pnpm smoke:protocols --base-url http://localhost:3000` | Agent Card discovery, MCP `initialize` + `tools/list`, mesh topology. Add `--hub-prefix ""` for a standalone `eve dev --agent hub` (mounted at `/eve/v1`) and `--token` for deployed targets | No |

The hub evals in `agents/hub/evals/bridge.eval.ts` are deterministic, and the `offline` set never calls a model:

| Id | Tags | Verifies |
| --- | --- | --- |
| `bridge/0000` | offline, wiring | `/eve/v1/info`: Code Mode `workflow`, the `defineDynamic` resolver, `governed_federation`, the analyst/verifier peers, and the A2A, Agent Card, MCP, and mesh routes |
| `bridge/0001` | offline, a2a | The public Agent Card parses with `parseAgentCard` and yields a valid `a2a_<slug>` name |
| `bridge/0002` | offline, a2a | A2A JSON-RPC refuses requests without `A2A-Version: 1.0` and hides unknown tasks |
| `bridge/0003` | offline, mcp | MCP `initialize` and the four `agent_*` tools |
| `bridge/0004` | offline, mesh | Topology has hub, analyst, and verifier nodes, and no dangling edges |
| `bridge/0005` | offline, code-mode | A `mockModel`-scripted DAG over a peer tool synthesized from a raw Agent Card: analyst ∥ verifier → `governed_federation` → approve → exactly one A2A v1.0 `SendMessage` (checked byte for byte) → merged reply |
| `bridge/0006` | offline, code-mode | The same DAG denied: nothing is sent, and a refused-hand-off envelope is recorded |
| `bridge/0007` | live | A real hub turn must park on `ctx.ask` before external delegation. Skipped unless the hub runs on a `mockModel` or `BRIDGE_EVE_LIVE_EVALS=1` (it needs AI Gateway credentials and `allowToolStubs` on the hub's eve channel) |

> On hosts with Podman instead of Docker, prefix local `eve` commands with `EVE_DOCKER_PATH=/nonexistent/docker` (for example `EVE_DOCKER_PATH=/nonexistent/docker pnpm exec eve eval --agent hub`) so eve skips its container probe.

> `eve eval` and a standalone `eve dev --agent hub` run the hub alone, without the `vercel dev` workspace transport. Until the subagents fall back to a local transport, point them at any URL (the offline evals never call them): `BRIDGE_ANALYST_URL=http://127.0.0.1:3000/eve/analyst BRIDGE_VERIFIER_URL=http://127.0.0.1:3000/eve/verifier pnpm exec eve eval --agent hub`.

---

## Deploy with `eve deploy`

```bash
eve link                                    # pick or create the Vercel project (from the repo root)
vercel env add BLOB_READ_WRITE_TOKEN        # or connect a Blob store in the dashboard
vercel env add BRIDGE_DEMO_TOKEN            # optional: bearer for public demo callers
eve deploy                                  # installs, builds every agent + Next.js, deploys to production
# CI / agents:
eve deploy --project bridge-eve --non-interactive --yes
```

`eve deploy` runs `vercel deploy --prod`. It builds the Next.js app and each `agents/*` member as separate services in one project, wires Vercel Workflow for durable runs, and turns on trace sampling for **Agent Runs**. AI Gateway authenticates with the project's OIDC token, so no provider keys are needed.

Verify:

```bash
curl https://<app>.vercel.app/eve/hub/v1/health
eve remote connect --url https://<app>.vercel.app/eve/hub
vercel env pull .env.local && export $(grep VERCEL_OIDC_TOKEN .env.local | xargs)   # MCP/A2A accept Vercel OIDC
pnpm smoke:protocols --base-url https://<app>.vercel.app --token "$VERCEL_OIDC_TOKEN"
pnpm exec eve eval --agent hub --url https://<app>.vercel.app/eve/hub --tag offline
```

Then point Zed at the deployment (`bridge-eve-hub-deployed` in `docs/zed-acp-config.json`). `eve acp --url` gets a short-lived OIDC token from your Vercel session. Point MCP clients at `https://<app>.vercel.app/eve/hub/v1/mcp`.

### Environment

| Variable | Purpose |
| --- | --- |
| `BLOB_READ_WRITE_TOKEN` | Store the mesh in Vercel Blob. Unset: local `.data/bridge-eve/` |
| `BRIDGE_DATA_DIR` | Override the local mesh directory |
| `BRIDGE_PUBLIC_ORIGIN` | Origin for resolving same-origin peer paths such as `/eve/analyst/v1/a2a` behind a proxy |
| `BRIDGE_HUB_OIDC_SUBJECT` | Pin the exact Vercel OIDC subject the specialists accept as a forwarder |
| `BRIDGE_A2A_TOKEN_<SLUG>` | Outbound bearer for one external peer, such as `BRIDGE_A2A_TOKEN_ACME_RESEARCH`. Tokens never enter the mesh store |
| `BRIDGE_ALLOW_INSECURE_PEERS` | `1` accepts plain-http peers off loopback (lab networks only) |
| `BRIDGE_DEMO_TOKEN` | Bearer accepted by the hub's eve channel for demo callers |
| `BRIDGE_ANALYST_URL`, `BRIDGE_VERIFIER_URL` | Explicit workspace-peer transport outside Vercel |
| `BRIDGE_EVE_LIVE_EVALS` | `1` runs the live eval against a real model |
| `BRIDGE_MOCK_MODEL` | `1` runs the hub, analyst, and verifier on the scripted offline models (`pnpm demo` sets it) |
| `ANTHROPIC_API_KEY` | Without AI Gateway credentials, run all three agents on Anthropic directly (`pnpm live`) |
| `BRIDGE_ANTHROPIC_<AGENT>_MODEL` | Anthropic model ID for `HUB`, `ANALYST`, or `VERIFIER` in that mode |
| `BRIDGE_DEMO_PEER_PORT` | Port for the `pnpm demo` A2A peer (default `3105`) |
| `VERCEL_AUTOMATION_BYPASS_SECRET` | Deployment Protection bypass for ACP, evals, and smoke tests |

---

## 90-second demo script

| Time | On screen | Say |
| --- | --- | --- |
| **0:00–0:10** | Protocol Mesh dashboard: hub in the center, analyst and verifier connected, four client lanes (Web, ACP, MCP, A2A) | "Agents speak four protocols: ACP in editors, MCP in coding tools, A2A between agents, and eve's own HTTP. bridge-eve is one hub that speaks all of them." |
| **0:10–0:25** | Paste `https://<partner>/` into **Register peer**. The card preview shows name, skills, and JSON-RPC URL, and a new external node animates in | "Any A2A v1.0 agent joins at runtime. We fetch its Agent Card, validate it, and `defineDynamic` turns it into a typed `a2a_northwind_fx_risk_desk` tool on the next turn. No redeploy." |
| **0:25–0:40** | Switch to **Zed**. The Agent panel shows *bridge-eve-hub* (ACP). Type: *"Assess the EUR deal: run the numbers and policy checks, then get FX pricing from Northwind."* | "This prompt goes from Zed over ACP. The editor gives the agent no file or terminal access." |
| **0:40–0:55** | Back to the dashboard. Envelopes stream in: `workflow` program → `analyst` ∥ `verifier` light up together, with the **forwarded principal** badge on both hops | "The hub writes one Code Mode program. Analyst and verifier run in parallel, as the original user and not as the hub, through Vercel OIDC and `forwardPrincipal`." |
| **0:55–1:10** | The external edge turns amber: **awaiting_approval**. Zed shows *Approve external delegation · Delegate / Keep in workspace*. Click **Delegate** | "Anything leaving the workspace is governed. The run parks on `ctx.ask` with zero compute; it's a durable Vercel Workflow, so it survives a redeploy. A person approves, and only then does one A2A `SendMessage` go out, without the user's identity." |
| **1:10–1:22** | The edge flashes green with latency. The merged answer lands in Zed. Run the same question from Claude Code over MCP (`agent_start` → `agent_get`) | "Same hub, different door: MCP gets the same governed plan." |
| **1:22–1:30** | Terminal: `pnpm test` and `pnpm exec eve eval --agent hub`, all green, no API keys | "Every protocol path has deterministic tests and offline evals. bridge-eve: one hub, four protocols, every hop on the map." |

---

## Frontend stack

The Protocol Mesh dashboard (`app/`) is a Next.js app that deploys with the agents as one project.

| Concern | Implementation |
| --- | --- |
| Data fetching | TanStack Query in `app/_components/use-mesh.ts`. Hop diffing uses a `seen` set in arrival order, and peer mutations are optimistic. Every `/mesh/*` response is decoded with the same Effect `Schema` the hub encodes with. |
| Components | 12 `shadcn/ui` primitives and 9 AI Elements: `Conversation`, `Message`, `Reasoning`, `Tool`, `Confirmation`, `Suggestions`, `Task`, `CodeBlock`, `Shimmer`. |
| Markdown | `Streamdown` with `@streamdown/code` and `@streamdown/mermaid`. |
| UI SDK | `@ui-sdk/react` `Drawer`, `Tabs`, `SegmentedControl`, and `Collapsible`, plus the singleton WebMCP `agent-bridge.ts`. |
| Generative UI | `@json-render/shadcn` renders the Mesh Governance & Protocol Health Card. Inline ```` ```json-render ```` fences render the same way. |
| Analytics | `@vercel/analytics` events `peer_registered` and `protocol_connect_copied`, plus `@vercel/speed-insights`. |

**Test totals:** 141 Vitest tests across 6 test files, including `tests/frontend-ui.test.ts` and `tests/models.test.ts`.

**Podman hosts:** prefix local `eve` commands with `EVE_DOCKER_PATH=/nonexistent/docker` (`eve build`,
`eve eval`, `eve info`), and for `pnpm smoke:protocols` too, since it runs `eve acp --help`.

## Repository layout

```text
agents/
  hub/agent/        federation coordinator: channels (eve, a2a, mcp, mesh), Code Mode, dynamic A2A tools,
                    governed_federation, workspace subagents, envelope hook, instrumentation
  hub/evals/        deterministic eve evals (bridge.eval.ts, support.ts, evals.config.ts)
  analyst/agent/    quantitative specialist (just-bash Python/JS), A2A card, trusts the hub as forwarder
  verifier/agent/   policy specialist (policy_check), A2A card, trusts the hub as forwarder
app/                Protocol Mesh dashboard (Next.js)
lib/                contracts.ts (Effect Schema) · effect-schema.ts (toEveSchema) · errors.ts (tagged errors)
                    a2a-helpers.ts (Schema + effect/http) · mesh-store.ts (services, layers, Graph) · config.ts
docs/               zed-acp-config.json · mcp-client-config.json
scripts/            smoke-protocols.ts
tests/              Vitest + @effect/vitest unit suite
```
