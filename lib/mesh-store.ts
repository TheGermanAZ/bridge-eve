import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildDynamicToolName } from "./a2a-helpers";
import {
  BRIDGE_ROUTES,
  type A2AAgentCard,
  type MeshTopology,
  type ProtocolEnvelope,
  type ProtocolKind,
  type RegisteredPeer,
  type TopologyEdge,
  type TopologyNode,
} from "./contracts";

/**
 * Shared mesh state for the hub, its tools, and the dashboard: registered A2A peers and a log of
 * protocol envelopes (one per cross-agent or cross-protocol hop).
 *
 * Storage: Vercel Blob (private, JSON documents) when `BLOB_READ_WRITE_TOKEN` is set, otherwise
 * JSON files under `BRIDGE_DATA_DIR` or `.data/bridge-eve/`. Both are last-writer-wins documents,
 * fine for a demo mesh; a busy deployment would move envelopes to an append-only store.
 */

export type StorageBackend = "vercel-blob" | "local";

export interface MeshStoreOptions {
  /** Local directory for JSON documents. Defaults to `BRIDGE_DATA_DIR` or `.data/bridge-eve`. */
  readonly dataDir?: string;
  /** Blob pathname prefix. Defaults to `bridge-eve`. */
  readonly blobPrefix?: string;
}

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

interface PeersDocument {
  readonly version: 1;
  /** Set once the built-ins were written, so removing every peer doesn't re-seed them. */
  readonly seededAt: string;
  readonly peers: RegisteredPeer[];
}

interface EnvelopesDocument {
  readonly version: 1;
  readonly envelopes: ProtocolEnvelope[];
}

/** One JSON document store: read returns `undefined` when the document doesn't exist yet. */
interface DocumentBackend {
  readonly kind: StorageBackend;
  read<T>(name: string): Promise<T | undefined>;
  write(name: string, value: unknown): Promise<void>;
}

function localBackend(dataDir: string): DocumentBackend {
  return {
    kind: "local",
    async read<T>(name: string) {
      try {
        return JSON.parse(await readFile(path.join(dataDir, name), "utf8")) as T;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      }
    },
    async write(name, value) {
      await mkdir(dataDir, { recursive: true });
      const target = path.join(dataDir, name);
      // Write then rename, so a reader never sees a half-written document.
      const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
      await rename(temp, target);
    },
  };
}

function blobBackend(prefix: string): DocumentBackend {
  const pathname = (name: string) => `${prefix.replace(/\/+$/g, "")}/${name}`;
  return {
    kind: "vercel-blob",
    async read<T>(name: string) {
      // Imported lazily so local runs and tests never load the Blob SDK.
      const { get } = await import("@vercel/blob");
      const result = await get(pathname(name), { access: "private", useCache: false }).catch(
        (error: unknown) => {
          if (error instanceof Error && error.name === "BlobNotFoundError") return null;
          throw error;
        },
      );
      if (result === null || result.statusCode !== 200) return undefined;
      return JSON.parse(await new Response(result.stream).text()) as T;
    },
    async write(name, value) {
      const { put } = await import("@vercel/blob");
      await put(pathname(name), JSON.stringify(value), {
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "application/json",
        cacheControlMaxAge: 60,
      });
    },
  };
}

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

/** Serializes read-modify-write cycles within one process. */
function createMutex() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => undefined);
    return run;
  };
}

const CLIENT_NODES: readonly (TopologyNode & { readonly protocol: ProtocolKind; readonly edgeLabel: string })[] = [
  { id: "web-client", label: "Web dashboard", kind: "client", protocols: ["web"], status: "online", protocol: "web", edgeLabel: "eve HTTP session" },
  { id: "mcp-client", label: "MCP clients", kind: "client", protocols: ["mcp"], status: "online", protocol: "mcp", edgeLabel: "Streamable HTTP MCP" },
  { id: "a2a-client", label: "A2A callers", kind: "client", protocols: ["a2a"], status: "online", protocol: "a2a", edgeLabel: "A2A v1.0 JSON-RPC" },
  { id: "acp-client", label: "ACP editors", kind: "client", protocols: ["acp"], status: "online", protocol: "acp", edgeLabel: "Agent Client Protocol" },
];

export function createMeshStore(options: MeshStoreOptions = {}): MeshStore {
  const documents: DocumentBackend = process.env.BLOB_READ_WRITE_TOKEN
    ? blobBackend(options.blobPrefix ?? "bridge-eve")
    : localBackend(
        path.resolve(options.dataDir ?? process.env.BRIDGE_DATA_DIR ?? path.join(".data", "bridge-eve")),
      );
  const exclusive = createMutex();

  async function readPeersDocument(): Promise<PeersDocument> {
    const existing = await documents.read<PeersDocument>(PEERS_DOC);
    if (existing !== undefined && Array.isArray(existing.peers)) return existing;
    const seeded: PeersDocument = {
      version: 1,
      seededAt: new Date().toISOString(),
      peers: seedPeers(),
    };
    await documents.write(PEERS_DOC, seeded);
    return seeded;
  }

  async function readStoredEnvelopes(): Promise<ProtocolEnvelope[]> {
    const existing = await documents.read<EnvelopesDocument>(ENVELOPES_DOC);
    return Array.isArray(existing?.envelopes) ? existing.envelopes : [];
  }

  async function listPeers(): Promise<RegisteredPeer[]> {
    return exclusive(async () => [...(await readPeersDocument()).peers]);
  }

  async function listEnvelopes(limit = DEFAULT_ENVELOPE_LIMIT): Promise<ProtocolEnvelope[]> {
    const size = Math.max(1, Math.min(Math.trunc(limit) || DEFAULT_ENVELOPE_LIMIT, MAX_ENVELOPES));
    const stored = await readStoredEnvelopes();
    const envelopes = stored.length > 0 ? stored : sampleEnvelopes();
    return [...envelopes]
      .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
      .slice(0, size);
  }

  return {
    backend: () => documents.kind,

    listPeers,

    upsertPeer(peer) {
      return exclusive(async () => {
        const current = await readPeersDocument();
        const index = current.peers.findIndex((entry) => entry.slug === peer.slug);
        const peers = [...current.peers];
        if (index === -1) peers.push(peer);
        else peers[index] = { ...peer, registeredAt: current.peers[index]!.registeredAt };
        await documents.write(PEERS_DOC, { ...current, peers } satisfies PeersDocument);
        return index === -1 ? peer : peers[index]!;
      });
    },

    removePeer(slug) {
      return exclusive(async () => {
        const current = await readPeersDocument();
        const peers = current.peers.filter((entry) => entry.slug !== slug);
        if (peers.length === current.peers.length) return false;
        await documents.write(PEERS_DOC, { ...current, peers } satisfies PeersDocument);
        return true;
      });
    },

    listEnvelopes,

    appendEnvelope(envelope) {
      return exclusive(async () => {
        const stored = await readStoredEnvelopes();
        const envelopes = [envelope, ...stored.filter((entry) => entry.envelopeId !== envelope.envelopeId)]
          .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
          .slice(0, MAX_ENVELOPES);
        await documents.write(ENVELOPES_DOC, { version: 1, envelopes } satisfies EnvelopesDocument);
        return envelope;
      });
    },

    async getTopology() {
      const [peers, envelopes] = await Promise.all([listPeers(), listEnvelopes(200)]);
      const now = Date.now();
      const recent = envelopes.filter((entry) => now - Date.parse(entry.timestamp) <= ACTIVE_WINDOW_MS);
      const crossed = (from: string, to: string, protocol: ProtocolKind) =>
        recent.some((entry) => entry.source === from && entry.target === to && entry.protocol === protocol);

      const nodes: TopologyNode[] = [
        ...CLIENT_NODES.map(({ protocol: _protocol, edgeLabel: _edgeLabel, ...node }) => node),
        { id: "hub", label: "Federation hub", kind: "hub", protocols: ["web", "mcp", "a2a", "acp", "remote-eve"], status: "online" },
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
            to: "hub",
            protocol: client.protocol,
            label: client.edgeLabel,
            active: crossed(client.id, "hub", client.protocol),
          }),
        ),
        ...peers.map(
          (peer): TopologyEdge => ({
            from: "hub",
            to: peer.slug,
            protocol: peer.protocol,
            label:
              peer.status === "local-built-in"
                ? `workspace subagent (${peer.generatedToolName})`
                : `${peer.generatedToolName} → ${peer.rpcUrl}`,
            active: crossed("hub", peer.slug, peer.protocol),
          }),
        ),
      ];
      return {
        storageBackend: documents.kind,
        updatedAt: new Date(now).toISOString(),
        nodes,
        edges,
        peers,
      };
    },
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
