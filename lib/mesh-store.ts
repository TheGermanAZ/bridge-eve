import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  Config,
  Context,
  Effect,
  Graph,
  Layer,
  ManagedRuntime,
  Option,
  Redacted,
  Schedule,
  Schema,
  Semaphore,
} from "effect";
import { buildDynamicToolName } from "./a2a-helpers";
import { withCurrentEnv } from "./config";
import {
  BRIDGE_ROUTES,
  ProtocolEnvelopeSchema,
  RegisteredPeerSchema,
  type A2AAgentCard,
  type MeshTopology,
  type ProtocolEnvelope,
  type ProtocolKind,
  type RegisteredPeer,
  type StorageBackend,
  type TopologyEdge,
  type TopologyNode,
} from "./contracts";
import { MeshStorageError } from "./errors";

/**
 * Shared mesh state for the hub, its tools, and the dashboard: registered A2A peers and a log of
 * protocol envelopes (one per cross-agent or cross-protocol hop).
 *
 * Built as Effect services:
 * - {@link DocumentBackendService}: JSON documents on Vercel Blob ({@link VercelBlobMeshBackendLive},
 *   private blobs, when `BLOB_READ_WRITE_TOKEN` is set) or local files
 *   ({@link LocalFsMeshBackendLive}, under `BRIDGE_DATA_DIR` or `.data/bridge-eve/`).
 * - {@link MeshStoreService}: peers, envelopes, and the topology graph over that backend, with one
 *   `Semaphore` per document so read-modify-write cycles never interleave.
 *
 * {@link createMeshStore} wraps both in a `ManagedRuntime` and exposes the Promise API the agent
 * tools, hooks, and channel routes call. Both backends are last-writer-wins documents, fine for a
 * demo mesh; a busy deployment would move envelopes to an append-only store.
 */

export type { StorageBackend } from "./contracts";

export interface MeshStoreOptions {
  /** Local directory for JSON documents. Defaults to `BRIDGE_DATA_DIR` or `.data/bridge-eve`. */
  readonly dataDir?: string;
  /** Blob pathname prefix. Defaults to `bridge-eve`. */
  readonly blobPrefix?: string;
}

/** Promise facade over {@link MeshStoreService}, for code that isn't written in Effect. */
export interface MeshStore {
  backend(): StorageBackend;
  listPeers(): Promise<RegisteredPeer[]>;
  upsertPeer(peer: RegisteredPeer): Promise<RegisteredPeer>;
  removePeer(slug: string): Promise<boolean>;
  listEnvelopes(limit?: number): Promise<ProtocolEnvelope[]>;
  appendEnvelope(envelope: ProtocolEnvelope): Promise<ProtocolEnvelope>;
  getTopology(): Promise<MeshTopology>;
}

/** Slugs of the workspace members the hub reaches as `defineWorkspaceAgent` subagents. */
export const BUILT_IN_PEER_SLUGS = ["analyst", "verifier"] as const;
/** The demo card seeded beside the built-ins. It points at example.com and never answers. */
export const SAMPLE_PEER_SLUG = "sample-external-research";

const PEERS_DOC = "peers.json";
const ENVELOPES_DOC = "envelopes.json";
/** Keep the log bounded; the dashboard shows the newest few dozen. */
const MAX_ENVELOPES = 500;
const DEFAULT_ENVELOPE_LIMIT = 50;
/** An edge counts as active when an envelope crossed it this recently. */
const ACTIVE_WINDOW_MS = 15 * 60 * 1000;

// ---------------------------------------------------------------------------------------------
// Stored documents
// ---------------------------------------------------------------------------------------------

/**
 * `peers.json`. Entries decode one at a time (see {@link decodeEntries}), so one malformed peer
 * can't hide the rest. `seededAt` is set once the built-ins were written, so removing every peer
 * doesn't re-seed them.
 */
const PeersDocumentSchema = Schema.Struct({
  version: Schema.optionalKey(Schema.Finite),
  seededAt: Schema.optionalKey(Schema.String),
  peers: Schema.Array(Schema.Unknown),
});

const EnvelopesDocumentSchema = Schema.Struct({
  version: Schema.optionalKey(Schema.Finite),
  envelopes: Schema.Array(Schema.Unknown),
});

interface PeersDocument {
  readonly version: 1;
  readonly seededAt: string;
  readonly peers: readonly RegisteredPeer[];
}

interface EnvelopesDocument {
  readonly version: 1;
  readonly envelopes: readonly ProtocolEnvelope[];
}

const isRegisteredPeer = Schema.is(RegisteredPeerSchema);
const isProtocolEnvelope = Schema.is(ProtocolEnvelopeSchema);

function decodeEntries<A>(entries: readonly unknown[], guard: (value: unknown) => value is A, document: string): A[] {
  const valid = entries.filter(guard);
  if (valid.length !== entries.length) {
    console.warn(`[mesh-store] skipped ${entries.length - valid.length} malformed entr(ies) in ${document}`);
  }
  return valid;
}

// ---------------------------------------------------------------------------------------------
// DocumentBackendService: one JSON document store
// ---------------------------------------------------------------------------------------------

export interface DocumentBackendApi {
  readonly kind: StorageBackend;
  /** The parsed document, or `undefined` when it doesn't exist yet. */
  read(name: string): Effect.Effect<unknown, MeshStorageError>;
  write(name: string, value: unknown): Effect.Effect<void, MeshStorageError>;
}

export class DocumentBackendService extends Context.Service<DocumentBackendService, DocumentBackendApi>()(
  "bridge-eve/DocumentBackendService",
) {}

/** Returns a per-key `Semaphore(1)`, creating it on first use. */
function makeKeyedLocks(): Effect.Effect<(key: string) => Semaphore.Semaphore> {
  return Effect.sync(() => {
    const locks = new Map<string, Semaphore.Semaphore>();
    return (key: string) => {
      let lock = locks.get(key);
      if (lock === undefined) {
        lock = Semaphore.makeUnsafe(1);
        locks.set(key, lock);
      }
      return lock;
    };
  });
}

/**
 * JSON files in `dataDir`. Writes go to a temp file then `rename`, so a reader never sees a
 * half-written document, and a per-document `Semaphore` keeps concurrent writers from racing on
 * the same temp file.
 */
export const LocalFsMeshBackendLive = (dataDir: string): Layer.Layer<DocumentBackendService> =>
  Layer.effect(
    DocumentBackendService,
    Effect.gen(function* () {
      const lockFor = yield* makeKeyedLocks();
      let writes = 0;
      const storageError = (operation: "read" | "write", document: string) => (cause: unknown) =>
        MeshStorageError.of({ operation, document, backend: "local", cause });

      return DocumentBackendService.of({
        kind: "local",
        read: (name) =>
          Effect.tryPromise({
            try: async () => {
              try {
                return JSON.parse(await readFile(path.join(dataDir, name), "utf8")) as unknown;
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
                throw error;
              }
            },
            catch: storageError("read", name),
          }).pipe(Effect.withSpan("bridge.local.read", { attributes: { document: name } })),
        write: (name, value) =>
          Effect.tryPromise({
            try: async () => {
              await mkdir(dataDir, { recursive: true });
              const target = path.join(dataDir, name);
              writes += 1;
              const temp = `${target}.${process.pid}.${Date.now()}.${writes}.tmp`;
              await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
              await rename(temp, target);
            },
            catch: storageError("write", name),
          }).pipe(
            Semaphore.withPermit(lockFor(name)),
            Effect.withSpan("bridge.local.write", { attributes: { document: name } }),
          ),
      });
    }),
  );

/** Transient Blob API failures retry twice: 100 ms, then 200 ms. */
const BLOB_RETRY_SCHEDULE = Schedule.max([Schedule.exponential("100 millis"), Schedule.recurs(2)]);

/**
 * Private JSON blobs under `prefix/`. The token comes from `Config.Redacted("BLOB_READ_WRITE_TOKEN")`
 * and is unwrapped only at the SDK call. The SDK is imported lazily, so local runs and tests never
 * load it.
 */
export const VercelBlobMeshBackendLive = (prefix: string): Layer.Layer<DocumentBackendService, Config.ConfigError> =>
  Layer.effect(
    DocumentBackendService,
    Effect.gen(function* () {
      const token = yield* withCurrentEnv(
        Effect.gen(function* () {
          return yield* Config.Redacted("BLOB_READ_WRITE_TOKEN");
        }),
      );
      const pathname = (name: string) => `${prefix.replace(/\/+$/g, "")}/${name}`;
      const storageError = (operation: "read" | "write", document: string) => (cause: unknown) =>
        MeshStorageError.of({ operation, document, backend: "vercel-blob", cause });

      return DocumentBackendService.of({
        kind: "vercel-blob",
        read: (name) =>
          Effect.tryPromise({
            try: async () => {
              const { get } = await import("@vercel/blob");
              const result = await get(pathname(name), {
                access: "private",
                useCache: false,
                token: Redacted.value(token),
              }).catch((error: unknown) => {
                if (error instanceof Error && error.name === "BlobNotFoundError") return null;
                throw error;
              });
              if (result === null || result.statusCode !== 200) return undefined;
              return JSON.parse(await new Response(result.stream).text()) as unknown;
            },
            catch: storageError("read", name),
          }).pipe(
            Effect.retry(BLOB_RETRY_SCHEDULE),
            Effect.withSpan("bridge.blob.read", { attributes: { document: name } }),
          ),
        write: (name, value) =>
          Effect.tryPromise({
            try: async () => {
              const { put } = await import("@vercel/blob");
              await put(pathname(name), JSON.stringify(value), {
                access: "private",
                addRandomSuffix: false,
                allowOverwrite: true,
                contentType: "application/json",
                cacheControlMaxAge: 60,
                token: Redacted.value(token),
              });
            },
            catch: storageError("write", name),
          }).pipe(
            Effect.retry(BLOB_RETRY_SCHEDULE),
            Effect.withSpan("bridge.blob.write", { attributes: { document: name } }),
          ),
      });
    }),
  );

/** `"vercel-blob"` when a non-empty `BLOB_READ_WRITE_TOKEN` is configured, else `"local"`. */
export const selectStorageBackend: Effect.Effect<StorageBackend> = Effect.gen(function* () {
  const token = yield* Config.option(Config.Redacted("BLOB_READ_WRITE_TOKEN"));
  return Option.isSome(token) && Redacted.value(token.value).trim() !== "" ? "vercel-blob" : "local";
}).pipe(withCurrentEnv, Effect.orElseSucceed((): StorageBackend => "local"));

function resolveDataDir(options: MeshStoreOptions): string {
  const fromEnv = process.env.BRIDGE_DATA_DIR;
  return path.resolve(options.dataDir ?? (fromEnv ? fromEnv : path.join(".data", "bridge-eve")));
}

/** The backend layer for `kind`. */
export function DocumentBackendLayer(
  kind: StorageBackend,
  options: MeshStoreOptions = {},
): Layer.Layer<DocumentBackendService, Config.ConfigError> {
  return kind === "vercel-blob"
    ? VercelBlobMeshBackendLive(options.blobPrefix ?? "bridge-eve")
    : LocalFsMeshBackendLive(resolveDataDir(options));
}

// ---------------------------------------------------------------------------------------------
// Seed data
// ---------------------------------------------------------------------------------------------

function minutesAgo(now: number, minutes: number): string {
  return new Date(now - minutes * 60_000).toISOString();
}

function builtInCard(name: "analyst" | "verifier"): A2AAgentCard {
  if (name === "analyst") {
    return {
      name: "analyst",
      description:
        "Quantitative analyst workspace agent: runs Python and JavaScript in a just-bash sandbox to compute, model, and summarize data.",
      url: BRIDGE_ROUTES.analystA2A,
      version: "workspace",
      skills: [
        {
          id: "quant-analysis",
          name: "quant-analysis",
          description: "Reproducible quantitative analysis with sandboxed Python or JavaScript.",
          tags: ["analysis", "python", "statistics"],
        },
      ],
      capabilities: { streaming: true, pushNotifications: false },
    };
  }
  return {
    name: "verifier",
    description:
      "Policy and compliance verifier workspace agent: audits proposed actions and returns a structured risk verdict.",
    url: BRIDGE_ROUTES.verifierA2A,
    version: "workspace",
    skills: [
      {
        id: "policy-audit",
        name: "policy-audit",
        description: "Audit an action against data-handling, delegation, and spend policies.",
        tags: ["policy", "compliance", "risk"],
      },
    ],
    capabilities: { streaming: true, pushNotifications: false },
  };
}

/** The peers a fresh store starts with: both workspace specialists and one labelled sample. */
export function seedPeers(now = Date.now()): RegisteredPeer[] {
  const at = new Date(now).toISOString();
  const builtIns = BUILT_IN_PEER_SLUGS.map(
    (slug): RegisteredPeer => ({
      slug,
      name: slug,
      cardUrl: `/eve/${slug}/.well-known/agent-card.json`,
      rpcUrl: slug === "analyst" ? BRIDGE_ROUTES.analystA2A : BRIDGE_ROUTES.verifierA2A,
      // The hub reaches these through defineWorkspaceAgent (eve's remote-agent protocol),
      // with forwardPrincipal; their A2A channels are there for outside callers.
      protocol: "remote-eve",
      status: "local-built-in",
      card: builtInCard(slug),
      generatedToolName: slug,
      registeredAt: at,
      lastProbedAt: at,
    }),
  );
  const sample: RegisteredPeer = {
    slug: SAMPLE_PEER_SLUG,
    name: "Sample External Research Agent (demo card)",
    cardUrl: "https://example.com/.well-known/agent-card.json",
    rpcUrl: "https://example.com/a2a/v1",
    protocol: "a2a",
    status: "unreachable",
    card: {
      name: "Sample External Research Agent",
      description:
        "[SAMPLE] Illustrative A2A v1.0 card seeded for the dashboard. It points at example.com and never answers; register a real peer to delegate.",
      url: "https://example.com/a2a/v1",
      version: "1.0.0-sample",
      skills: [
        {
          id: "literature-scan",
          name: "Literature scan",
          description: "Sample skill: summarize recent public sources on a topic.",
          tags: ["sample", "research"],
        },
      ],
      capabilities: { streaming: true, pushNotifications: false },
    },
    generatedToolName: buildDynamicToolName(SAMPLE_PEER_SLUG),
    registeredAt: at,
    lastProbedAt: at,
  };
  return [...builtIns, sample];
}

/**
 * Sample envelopes shown while the log is empty, timestamped relative to the read so the
 * dashboard looks alive on first load. Every one carries `isSample: true` and is never persisted.
 */
export function sampleEnvelopes(now = Date.now()): ProtocolEnvelope[] {
  const base = {
    isSample: true,
    principalId: "sample-user",
  } as const;
  const samples: ProtocolEnvelope[] = [
    {
      ...base,
      envelopeId: "sample-01",
      timestamp: minutesAgo(now, 12),
      protocol: "web",
      source: "web-client",
      target: "hub",
      method: "POST /eve/hub/v1/session",
      forwardedPrincipal: false,
      latencyMs: 38,
      status: "ok",
      summary: "Browser session asked the hub for a Q3 churn forecast with a compliance check.",
      payloadPreview: { messageChars: 74 },
    },
    {
      ...base,
      envelopeId: "sample-02",
      timestamp: minutesAgo(now, 11.8),
      protocol: "remote-eve",
      source: "hub",
      target: "analyst",
      method: "subagent analyst",
      forwardedPrincipal: true,
      latencyMs: 8_420,
      status: "ok",
      summary: "Hub delegated the forecast to the analyst; the user's identity was forwarded.",
      payloadPreview: { tool: "analyst", outcome: "completed" },
    },
    {
      ...base,
      envelopeId: "sample-03",
      timestamp: minutesAgo(now, 11.5),
      protocol: "remote-eve",
      source: "hub",
      target: "verifier",
      method: "subagent verifier",
      forwardedPrincipal: true,
      latencyMs: 2_960,
      status: "ok",
      summary: "Verifier returned verdict 'allow' (risk 0.18) for sharing aggregate churn figures.",
      payloadPreview: { verdict: "allow", riskScore: 0.18 },
    },
    {
      ...base,
      envelopeId: "sample-04",
      timestamp: minutesAgo(now, 7),
      protocol: "mcp",
      source: "mcp-client",
      target: "hub",
      method: "tools/call agent_start",
      forwardedPrincipal: false,
      latencyMs: 112,
      status: "ok",
      summary: "An MCP client started a hub invocation over Streamable HTTP.",
    },
    {
      ...base,
      envelopeId: "sample-05",
      timestamp: minutesAgo(now, 4),
      protocol: "a2a",
      source: "hub",
      target: SAMPLE_PEER_SLUG,
      method: "SendMessage",
      forwardedPrincipal: false,
      latencyMs: 0,
      status: "awaiting_approval",
      summary: "Governed federation paused for a human before delegating outside the workspace.",
      payloadPreview: { tool: "governed_federation", peer: SAMPLE_PEER_SLUG },
    },
    {
      ...base,
      envelopeId: "sample-06",
      timestamp: minutesAgo(now, 2),
      protocol: "acp",
      source: "acp-client",
      target: "hub",
      method: "session/prompt",
      forwardedPrincipal: false,
      latencyMs: 54,
      status: "ok",
      summary: "An editor connected over ACP asked the hub to explain the mesh topology.",
    },
  ];
  return samples.reverse(); // newest first, like listEnvelopes
}

// ---------------------------------------------------------------------------------------------
// Topology graph (effect `Graph.directed`)
// ---------------------------------------------------------------------------------------------

const HUB_NODE_ID = "hub";

const CLIENT_NODES: readonly (TopologyNode & { readonly protocol: ProtocolKind; readonly edgeLabel: string })[] = [
  { id: "web-client", label: "Web dashboard", kind: "client", protocols: ["web"], status: "online", protocol: "web", edgeLabel: "eve HTTP session" },
  { id: "mcp-client", label: "MCP clients", kind: "client", protocols: ["mcp"], status: "online", protocol: "mcp", edgeLabel: "Streamable HTTP MCP" },
  { id: "a2a-client", label: "A2A callers", kind: "client", protocols: ["a2a"], status: "online", protocol: "a2a", edgeLabel: "A2A v1.0 JSON-RPC" },
  { id: "acp-client", label: "ACP editors", kind: "client", protocols: ["acp"], status: "online", protocol: "acp", edgeLabel: "Agent Client Protocol" },
];

export type TopologyGraph = Graph.DirectedGraph<TopologyNode, TopologyEdge>;

export interface BuiltTopologyGraph {
  readonly graph: TopologyGraph;
  /** Node id -> graph node index. */
  readonly indexById: ReadonlyMap<string, Graph.NodeIndex>;
  /** Edges dropped because an endpoint isn't a node (or a node id repeated). */
  readonly dropped: readonly TopologyEdge[];
}

/**
 * Builds the mesh as a directed graph: one node per client surface, the hub, and each peer; one
 * edge per protocol hop. Duplicate node ids keep the first node; edges whose endpoints aren't
 * nodes are dropped and reported, so the dashboard never draws a dangling edge.
 */
export function buildTopologyGraph(
  nodes: readonly TopologyNode[],
  edges: readonly TopologyEdge[],
): BuiltTopologyGraph {
  const indexById = new Map<string, Graph.NodeIndex>();
  const dropped: TopologyEdge[] = [];
  const graph = Graph.directed<TopologyNode, TopologyEdge>((mutable) => {
    for (const node of nodes) {
      if (!indexById.has(node.id)) indexById.set(node.id, Graph.addNode(mutable, node));
    }
    for (const edge of edges) {
      const from = indexById.get(edge.from);
      const to = indexById.get(edge.to);
      if (from === undefined || to === undefined) dropped.push(edge);
      else Graph.addEdge(mutable, from, to, edge);
    }
  });
  return { graph, indexById, dropped };
}

/** Node ids reachable from `fromId` by following edges in either direction (breadth first). */
export function reachableFrom(built: BuiltTopologyGraph, fromId: string): string[] {
  const start = built.indexById.get(fromId);
  if (start === undefined) return [];
  return Array.from(Graph.values(Graph.bfs({ start: [start], direction: "undirected" })(built.graph)), (node) => node.id);
}

/** Node ids the hub reaches over outgoing edges (the peers it can delegate to). */
export function delegationTargets(built: BuiltTopologyGraph, fromId = HUB_NODE_ID): string[] {
  const start = built.indexById.get(fromId);
  if (start === undefined) return [];
  return Array.from(Graph.values(Graph.bfs({ start: [start], direction: "outgoing" })(built.graph)), (node) => node.id).filter(
    (id) => id !== fromId,
  );
}

function topologyFrom(
  peers: readonly RegisteredPeer[],
  envelopes: readonly ProtocolEnvelope[],
  storageBackend: StorageBackend,
  now: number,
): MeshTopology {
  const recent = envelopes.filter((entry) => now - Date.parse(entry.timestamp) <= ACTIVE_WINDOW_MS);
  const crossed = (from: string, to: string, protocol: ProtocolKind) =>
    recent.some((entry) => entry.source === from && entry.target === to && entry.protocol === protocol);

  const nodes: TopologyNode[] = [
    ...CLIENT_NODES.map(({ protocol: _protocol, edgeLabel: _edgeLabel, ...node }) => node),
    { id: HUB_NODE_ID, label: "Federation hub", kind: "hub", protocols: ["web", "mcp", "a2a", "acp", "remote-eve"], status: "online" },
    ...peers.map(
      (peer): TopologyNode => ({
        id: peer.slug,
        label: peer.card.name,
        kind: peer.status === "local-built-in" ? "workspace-agent" : "external-a2a",
        protocols: peer.status === "local-built-in" ? ["remote-eve", "a2a"] : [peer.protocol],
        status: peer.status,
      }),
    ),
  ];
  const edges: TopologyEdge[] = [
    ...CLIENT_NODES.map(
      (client): TopologyEdge => ({
        from: client.id,
        to: HUB_NODE_ID,
        protocol: client.protocol,
        label: client.edgeLabel,
        active: crossed(client.id, HUB_NODE_ID, client.protocol),
      }),
    ),
    ...peers.map(
      (peer): TopologyEdge => ({
        from: HUB_NODE_ID,
        to: peer.slug,
        protocol: peer.protocol,
        label:
          peer.status === "local-built-in"
            ? `workspace subagent (${peer.generatedToolName})`
            : `${peer.generatedToolName} → ${peer.rpcUrl}`,
        active: crossed(HUB_NODE_ID, peer.slug, peer.protocol),
      }),
    ),
  ];
  const { graph } = buildTopologyGraph(nodes, edges);
  return {
    storageBackend,
    updatedAt: new Date(now).toISOString(),
    nodes: Array.from(Graph.values(Graph.nodes(graph))),
    edges: Array.from(Graph.values(Graph.edges(graph)), (edge) => edge.data),
    peers,
  };
}

// ---------------------------------------------------------------------------------------------
// MeshStoreService
// ---------------------------------------------------------------------------------------------

export interface MeshStoreApi {
  readonly backend: StorageBackend;
  readonly listPeers: Effect.Effect<RegisteredPeer[], MeshStorageError>;
  upsertPeer(peer: RegisteredPeer): Effect.Effect<RegisteredPeer, MeshStorageError>;
  removePeer(slug: string): Effect.Effect<boolean, MeshStorageError>;
  listEnvelopes(limit?: number): Effect.Effect<ProtocolEnvelope[], MeshStorageError>;
  appendEnvelope(envelope: ProtocolEnvelope): Effect.Effect<ProtocolEnvelope, MeshStorageError>;
  readonly getTopology: Effect.Effect<MeshTopology, MeshStorageError>;
}

export class MeshStoreService extends Context.Service<MeshStoreService, MeshStoreApi>()("bridge-eve/MeshStoreService") {}

function byNewest(a: ProtocolEnvelope, b: ProtocolEnvelope): number {
  return Date.parse(b.timestamp) - Date.parse(a.timestamp);
}

/** {@link MeshStoreService} over whichever {@link DocumentBackendService} is in context. */
export const MeshStoreLive: Layer.Layer<MeshStoreService, never, DocumentBackendService> = Layer.effect(
  MeshStoreService,
  Effect.gen(function* () {
    const documents = yield* DocumentBackendService;
    // One permit per document: read-modify-write cycles on the same document never interleave.
    const peersLock = yield* Semaphore.make(1);
    const envelopesLock = yield* Semaphore.make(1);

    const readPeersDocument = Effect.gen(function* () {
      const raw = yield* documents.read(PEERS_DOC);
      const existing = Option.getOrUndefined(Schema.decodeUnknownOption(PeersDocumentSchema)(raw));
      if (existing !== undefined) {
        return {
          version: 1,
          seededAt: existing.seededAt ?? new Date().toISOString(),
          peers: decodeEntries(existing.peers, isRegisteredPeer, PEERS_DOC),
        } satisfies PeersDocument;
      }
      const seeded: PeersDocument = { version: 1, seededAt: new Date().toISOString(), peers: seedPeers() };
      yield* documents.write(PEERS_DOC, seeded);
      return seeded;
    });

    const readStoredEnvelopes = documents.read(ENVELOPES_DOC).pipe(
      Effect.map((raw) => {
        const existing = Option.getOrUndefined(Schema.decodeUnknownOption(EnvelopesDocumentSchema)(raw));
        return existing === undefined ? [] : decodeEntries(existing.envelopes, isProtocolEnvelope, ENVELOPES_DOC);
      }),
    );

    const listPeers = readPeersDocument.pipe(
      Effect.map((document) => [...document.peers]),
      Semaphore.withPermit(peersLock),
      Effect.withSpan("bridge.mesh.listPeers"),
    );

    const listEnvelopes = (limit = DEFAULT_ENVELOPE_LIMIT) =>
      readStoredEnvelopes.pipe(
        Effect.map((stored) => {
          const size = Math.max(1, Math.min(Math.trunc(limit) || DEFAULT_ENVELOPE_LIMIT, MAX_ENVELOPES));
          const envelopes = stored.length > 0 ? stored : sampleEnvelopes();
          return [...envelopes].sort(byNewest).slice(0, size);
        }),
        Effect.withSpan("bridge.mesh.listEnvelopes"),
      );

    return MeshStoreService.of({
      backend: documents.kind,

      listPeers,

      upsertPeer: (peer) =>
        Effect.gen(function* () {
          const current = yield* readPeersDocument;
          const index = current.peers.findIndex((entry) => entry.slug === peer.slug);
          const peers = [...current.peers];
          if (index === -1) peers.push(peer);
          else peers[index] = { ...peer, registeredAt: current.peers[index]!.registeredAt };
          yield* documents.write(PEERS_DOC, { ...current, peers } satisfies PeersDocument);
          return index === -1 ? peer : peers[index]!;
        }).pipe(Semaphore.withPermit(peersLock), Effect.withSpan("bridge.mesh.upsertPeer", { attributes: { slug: peer.slug } })),

      removePeer: (slug) =>
        Effect.gen(function* () {
          const current = yield* readPeersDocument;
          const peers = current.peers.filter((entry) => entry.slug !== slug);
          if (peers.length === current.peers.length) return false;
          yield* documents.write(PEERS_DOC, { ...current, peers } satisfies PeersDocument);
          return true;
        }).pipe(Semaphore.withPermit(peersLock), Effect.withSpan("bridge.mesh.removePeer", { attributes: { slug } })),

      listEnvelopes,

      appendEnvelope: (envelope) =>
        Effect.gen(function* () {
          const stored = yield* readStoredEnvelopes;
          const envelopes = [envelope, ...stored.filter((entry) => entry.envelopeId !== envelope.envelopeId)]
            .sort(byNewest)
            .slice(0, MAX_ENVELOPES);
          yield* documents.write(ENVELOPES_DOC, { version: 1, envelopes } satisfies EnvelopesDocument);
          return envelope;
        }).pipe(Semaphore.withPermit(envelopesLock), Effect.withSpan("bridge.mesh.appendEnvelope")),

      getTopology: Effect.all([listPeers, listEnvelopes(200)], { concurrency: 2 }).pipe(
        Effect.map(([peers, envelopes]) => topologyFrom(peers, envelopes, documents.kind, Date.now())),
        Effect.withSpan("bridge.mesh.getTopology"),
      ),
    });
  }),
);

/** The full store: {@link MeshStoreLive} over the backend `kind` names. */
export function MeshStoreLayer(
  kind: StorageBackend,
  options: MeshStoreOptions = {},
): Layer.Layer<MeshStoreService, Config.ConfigError> {
  return MeshStoreLive.pipe(Layer.provide(DocumentBackendLayer(kind, options)));
}

/** A `ManagedRuntime` for the store, with the backend picked from config (Blob token or not). */
export function makeMeshStoreRuntime(options: MeshStoreOptions = {}) {
  const kind = Effect.runSync(selectStorageBackend);
  return { kind, runtime: ManagedRuntime.make(MeshStoreLayer(kind, options)) };
}

export function createMeshStore(options: MeshStoreOptions = {}): MeshStore {
  const { kind, runtime } = makeMeshStoreRuntime(options);
  const run = <A>(f: (store: MeshStoreApi) => Effect.Effect<A, MeshStorageError>): Promise<A> =>
    runtime.runPromise(MeshStoreService.use(f));

  return {
    backend: () => kind,
    listPeers: () => run((store) => store.listPeers),
    upsertPeer: (peer) => run((store) => store.upsertPeer(peer)),
    removePeer: (slug) => run((store) => store.removePeer(slug)),
    listEnvelopes: (limit) => run((store) => store.listEnvelopes(limit)),
    appendEnvelope: (envelope) => run((store) => store.appendEnvelope(envelope)),
    getTopology: () => run((store) => store.getTopology),
  };
}

/** Builds an envelope with a fresh id and the current time; callers fill in the hop. */
export function newEnvelope(
  fields: Omit<ProtocolEnvelope, "envelopeId" | "timestamp"> & { readonly timestamp?: string },
): ProtocolEnvelope {
  return {
    ...fields,
    envelopeId: crypto.randomUUID(),
    timestamp: fields.timestamp ?? new Date().toISOString(),
  };
}

let shared: MeshStore | undefined;

/** One process-wide store for agent tools, hooks, and channel routes. */
export function meshStore(): MeshStore {
  shared ??= createMeshStore();
  return shared;
}
