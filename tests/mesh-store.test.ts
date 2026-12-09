import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "@effect/vitest";
import { Effect, Graph, Layer } from "effect";
import type { MeshTopology, TopologyEdge, TopologyNode } from "../lib/contracts";
import { MeshStorageError } from "../lib/errors";
import {
  DocumentBackendService,
  MeshStoreLayer,
  MeshStoreLive,
  MeshStoreService,
  buildTopologyGraph,
  createMeshStore,
  delegationTargets,
  reachableFrom,
  selectStorageBackend,
} from "../lib/mesh-store";
import { makeEnvelope, makePeer } from "./fixtures";

let dataDir: string;

beforeEach(async () => {
  // Force the local backend and keep every test in its own directory.
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
  vi.stubEnv("BRIDGE_DATA_DIR", "");
  dataDir = await mkdtemp(join(tmpdir(), "bridge-eve-mesh-"));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dataDir, { recursive: true, force: true });
});

function store() {
  return createMeshStore({ dataDir });
}

/** Lifts a facade call into the test's Effect. */
const call = <A>(promise: () => Promise<A>) => Effect.promise(promise);

function nodeFor(topology: MeshTopology, name: string) {
  return topology.nodes.find((node) => node.id === name || node.id.endsWith(`:${name}`) || node.label.toLowerCase() === name);
}

describe("createMeshStore (local backend)", () => {
  it("uses the local backend when no Blob token is set", () => {
    expect(store().backend()).toBe("local");
  });

  it.effect("writes only inside the configured dataDir", () => Effect.gen(function* () {
    const mesh = store();
    yield* call(() => mesh.upsertPeer(makePeer("acme-research")));
    yield* call(() => mesh.appendEnvelope(makeEnvelope()));
    expect((yield* call(() => readdir(dataDir, { recursive: true }))).length).toBeGreaterThan(0);
  }));
});

describe("peers", () => {
  it.effect("seeds the built-in analyst and verifier workspace peers on first read", () => Effect.gen(function* () {
    const peers = yield* call(() => store().listPeers());
    const builtIns = peers.filter((peer) => peer.status === "local-built-in").map((peer) => peer.slug);
    expect(builtIns).toEqual(expect.arrayContaining(["analyst", "verifier"]));
    for (const peer of peers) {
      expect(peer.generatedToolName).toMatch(/^[a-z0-9_]+$/);
      expect(peer.card.name.length).toBeGreaterThan(0);
    }
  }));

  it.effect("upserts a new peer and returns it", () => Effect.gen(function* () {
    const mesh = store();
    const peer = makePeer("acme-research");
    expect(yield* call(() => mesh.upsertPeer(peer))).toMatchObject({ slug: "acme-research", rpcUrl: peer.rpcUrl });
    const slugs = (yield* call(() => mesh.listPeers())).map((entry) => entry.slug);
    expect(slugs).toContain("acme-research");
  }));

  it.effect("replaces a peer with the same slug instead of duplicating it", () => Effect.gen(function* () {
    const mesh = store();
    yield* call(() => mesh.upsertPeer(makePeer("acme-research", { status: "online" })));
    yield* call(() => mesh.upsertPeer(makePeer("acme-research", { status: "unreachable", name: "Acme v2" })));
    const matches = (yield* call(() => mesh.listPeers())).filter((peer) => peer.slug === "acme-research");
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ status: "unreachable", name: "Acme v2" });
  }));

  it.effect("removes a peer once and reports whether anything was removed", () => Effect.gen(function* () {
    const mesh = store();
    yield* call(() => mesh.upsertPeer(makePeer("acme-research")));
    expect(yield* call(() => mesh.removePeer("acme-research"))).toBe(true);
    expect((yield* call(() => mesh.listPeers())).map((peer) => peer.slug)).not.toContain("acme-research");
    expect(yield* call(() => mesh.removePeer("acme-research"))).toBe(false);
    expect(yield* call(() => mesh.removePeer("never-registered"))).toBe(false);
  }));

  it.effect("persists peers across store instances on the same dataDir", () => Effect.gen(function* () {
    yield* call(() => store().upsertPeer(makePeer("persisted-peer")));
    const reopened = yield* call(() => store().listPeers());
    expect(reopened.map((peer) => peer.slug)).toContain("persisted-peer");
  }));

  it.effect("does not leak peers between isolated data directories", () => Effect.gen(function* () {
    yield* call(() => store().upsertPeer(makePeer("only-here")));
    const otherDir = yield* call(() => mkdtemp(join(tmpdir(), "bridge-eve-mesh-other-")));
    try {
      const other = yield* call(() => createMeshStore({ dataDir: otherDir }).listPeers());
      expect(other.map((peer) => peer.slug)).not.toContain("only-here");
    } finally {
      yield* call(() => rm(otherDir, { recursive: true, force: true }));
    }
  }));

  it.effect("keeps every peer when upserts race", () => Effect.gen(function* () {
    const mesh = store();
    const slugs = Array.from({ length: 8 }, (_, index) => `racer-${index}`);
    yield* call(() => Promise.all(slugs.map((slug) => mesh.upsertPeer(makePeer(slug)))));
    const stored = (yield* call(() => mesh.listPeers())).map((peer) => peer.slug);
    expect(stored).toEqual(expect.arrayContaining(slugs));
  }));
});

describe("protocol envelopes", () => {
  it.effect("seeds sample envelopes, all clearly marked isSample", () => Effect.gen(function* () {
    const envelopes = yield* call(() => store().listEnvelopes());
    expect(envelopes.length).toBeGreaterThan(0);
    for (const envelope of envelopes) expect(envelope.isSample).toBe(true);
    // The seed should show the mesh's protocol mix, not a single protocol.
    expect(new Set(envelopes.map((envelope) => envelope.protocol)).size).toBeGreaterThan(1);
  }));

  it.effect("records an appended envelope verbatim", () => Effect.gen(function* () {
    const mesh = store();
    const envelope = makeEnvelope({
      protocol: "mcp",
      method: "tools/call",
      status: "awaiting_approval",
      forwardedPrincipal: false,
      payloadPreview: { tool: "agent_start" },
    });
    expect(yield* call(() => mesh.appendEnvelope(envelope))).toEqual(envelope);
    const found = (yield* call(() => mesh.listEnvelopes())).find((entry) => entry.envelopeId === envelope.envelopeId);
    expect(found).toEqual(envelope);
  }));

  it.effect("honors the limit", () => Effect.gen(function* () {
    const mesh = store();
    for (let index = 0; index < 5; index += 1) yield* call(() => mesh.appendEnvelope(makeEnvelope()));
    expect((yield* call(() => mesh.listEnvelopes(2))).length).toBeLessThanOrEqual(2);
  }));

  it.effect("returns the most recent envelopes first when limited", () => Effect.gen(function* () {
    const mesh = store();
    const older = makeEnvelope({ timestamp: "2026-12-08T10:00:00.000Z" });
    const newer = makeEnvelope({ timestamp: "2026-12-08T11:00:00.000Z" });
    yield* call(() => mesh.appendEnvelope(older));
    yield* call(() => mesh.appendEnvelope(newer));
    const ids = (yield* call(() => mesh.listEnvelopes(1))).map((entry) => entry.envelopeId);
    expect(ids).toEqual([newer.envelopeId]);
  }));

  it.effect("keeps every envelope when appends race", () => Effect.gen(function* () {
    const mesh = store();
    const batch = Array.from({ length: 10 }, () => makeEnvelope());
    yield* call(() => Promise.all(batch.map((envelope) => mesh.appendEnvelope(envelope))));
    const ids = new Set((yield* call(() => mesh.listEnvelopes(500))).map((entry) => entry.envelopeId));
    for (const envelope of batch) expect(ids.has(envelope.envelopeId)).toBe(true);
  }));
});

describe("topology graph", () => {
  it.effect("connects the hub to its workspace specialists", () => Effect.gen(function* () {
    const topology = yield* call(() => store().getTopology());
    expect(topology.storageBackend).toBe("local");
    expect(Number.isNaN(Date.parse(topology.updatedAt))).toBe(false);

    const hub = nodeFor(topology, "hub");
    expect(hub?.kind).toBe("hub");
    for (const name of ["analyst", "verifier"]) {
      const node = nodeFor(topology, name);
      expect(node?.kind, `${name} node`).toBe("workspace-agent");
      const linked = topology.edges.some(
        (edge) => (edge.from === hub!.id && edge.to === node!.id) || (edge.from === node!.id && edge.to === hub!.id),
      );
      expect(linked, `hub <-> ${name} edge`).toBe(true);
    }
  }));

  it.effect("adds an external A2A node and edge for a registered peer, and drops them on removal", () => Effect.gen(function* () {
    const mesh = store();
    yield* call(() => mesh.upsertPeer(makePeer("acme-research")));
    const withPeer = yield* call(() => mesh.getTopology());
    const peerNode = withPeer.nodes.find((node) => node.kind === "external-a2a" && node.id.includes("acme-research"));
    expect(peerNode).toBeDefined();
    expect(peerNode!.protocols).toContain("a2a");
    expect(withPeer.edges.some((edge) => edge.to === peerNode!.id && edge.protocol === "a2a")).toBe(true);
    expect(withPeer.peers.map((peer) => peer.slug)).toContain("acme-research");

    yield* call(() => mesh.removePeer("acme-research"));
    const without = yield* call(() => mesh.getTopology());
    expect(without.nodes.some((node) => node.id === peerNode!.id)).toBe(false);
    expect(without.edges.some((edge) => edge.from === peerNode!.id || edge.to === peerNode!.id)).toBe(false);
  }));

  it.effect("mirrors peer status on the node", () => Effect.gen(function* () {
    const mesh = store();
    yield* call(() => mesh.upsertPeer(makePeer("flaky-peer", { status: "unreachable" })));
    const node = (yield* call(() => mesh.getTopology())).nodes.find((entry) => entry.id.includes("flaky-peer"));
    expect(node?.status).toBe("unreachable");
  }));

  it.effect("only has edges between known nodes and unique node ids", () => Effect.gen(function* () {
    const mesh = store();
    yield* call(() => mesh.upsertPeer(makePeer("acme-research")));
    yield* call(() => mesh.upsertPeer(makePeer("fx-desk")));
    const topology = yield* call(() => mesh.getTopology());
    const ids = topology.nodes.map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const edge of topology.edges) {
      expect(ids, `edge ${edge.from} -> ${edge.to}`).toContain(edge.from);
      expect(ids, `edge ${edge.from} -> ${edge.to}`).toContain(edge.to);
    }
  }));

  it.effect("routes every client surface into the hub", () => Effect.gen(function* () {
    const topology = yield* call(() => store().getTopology());
    const hub = nodeFor(topology, "hub")!;
    const clients = topology.nodes.filter((node) => node.kind === "client");
    for (const client of clients) {
      expect(topology.edges.some((edge) => edge.from === client.id && edge.to === hub.id), `${client.id} -> hub`).toBe(true);
    }
  }));
});

// ---------------------------------------------------------------------------------------------
// Effect services and layers
// ---------------------------------------------------------------------------------------------

/** An in-memory DocumentBackendService, so MeshStoreLive runs without a filesystem or Blob. */
function memoryBackend(documents = new Map<string, unknown>()) {
  return Layer.succeed(
    DocumentBackendService,
    DocumentBackendService.of({
      kind: "local",
      read: (name) => Effect.sync(() => structuredClone(documents.get(name))),
      write: (name, value) =>
        Effect.sync(() => {
          documents.set(name, structuredClone(value));
        }),
    }),
  );
}

const failingBackend = Layer.succeed(
  DocumentBackendService,
  DocumentBackendService.of({
    kind: "local",
    read: (name) => Effect.fail(MeshStorageError.of({ operation: "read", document: name, backend: "local", cause: new Error("disk on fire") })),
    write: (name) => Effect.fail(MeshStorageError.of({ operation: "write", document: name, backend: "local", cause: new Error("disk on fire") })),
  }),
);

describe("MeshStoreService (Effect layers)", () => {
  it.effect("runs over any DocumentBackendService, here an in-memory one", () => {
    const documents = new Map<string, unknown>();
    return Effect.gen(function* () {
      const mesh = yield* MeshStoreService;
      expect(mesh.backend).toBe("local");
      yield* mesh.upsertPeer(makePeer("in-memory-peer"));
      expect((yield* mesh.listPeers).map((peer) => peer.slug)).toContain("in-memory-peer");
      expect(documents.has("peers.json")).toBe(true);
    }).pipe(Effect.provide(MeshStoreLive.pipe(Layer.provide(memoryBackend(documents)))));
  });

  it.effect("serializes concurrent upserts with its per-document Semaphore", () =>
    Effect.gen(function* () {
      const mesh = yield* MeshStoreService;
      const slugs = Array.from({ length: 12 }, (_, index) => `fiber-${index}`);
      yield* Effect.forEach(slugs, (slug) => mesh.upsertPeer(makePeer(slug)), { concurrency: "unbounded" });
      const stored = (yield* mesh.listPeers).map((peer) => peer.slug);
      expect(stored).toEqual(expect.arrayContaining(slugs));
    }).pipe(Effect.provide(MeshStoreLayer("local", { dataDir }))),
  );

  it.effect("fails with a typed MeshStorageError when the backend fails", () =>
    Effect.gen(function* () {
      const mesh = yield* MeshStoreService;
      const error = yield* Effect.flip(mesh.listPeers);
      expect(error._tag).toBe("MeshStorageError");
      expect(error).toMatchObject({ operation: "read", document: "peers.json", backend: "local" });
      expect(error.message).toMatch(/disk on fire/);
    }).pipe(Effect.provide(MeshStoreLive.pipe(Layer.provide(failingBackend)))),
  );

  it.effect("drops malformed stored entries instead of failing the read", () => {
    const documents = new Map<string, unknown>([
      ["envelopes.json", { version: 1, envelopes: [makeEnvelope({ envelopeId: "good" }), { envelopeId: "bad", protocol: "smtp" }] }],
    ]);
    return Effect.gen(function* () {
      const mesh = yield* MeshStoreService;
      const ids = (yield* mesh.listEnvelopes(10)).map((envelope) => envelope.envelopeId);
      expect(ids).toEqual(["good"]);
    }).pipe(Effect.provide(MeshStoreLive.pipe(Layer.provide(memoryBackend(documents)))));
  });

  it.effect("selects Vercel Blob only when a non-empty BLOB_READ_WRITE_TOKEN is configured", () =>
    Effect.gen(function* () {
      expect(yield* selectStorageBackend).toBe("local");
      vi.stubEnv("BLOB_READ_WRITE_TOKEN", "vercel_blob_rw_test");
      expect(yield* selectStorageBackend).toBe("vercel-blob");
    }),
  );
});

// ---------------------------------------------------------------------------------------------
// Graph.directed topology
// ---------------------------------------------------------------------------------------------

const node = (id: string, kind: TopologyNode["kind"] = "external-a2a"): TopologyNode => ({
  id,
  label: id,
  kind,
  protocols: ["a2a"],
  status: "online",
});
const edge = (from: string, to: string): TopologyEdge => ({ from, to, protocol: "a2a", label: `${from}->${to}`, active: false });

describe("buildTopologyGraph (Graph.directed)", () => {
  it("builds a directed graph and reports edges with unknown endpoints", () => {
    const built = buildTopologyGraph(
      [node("web-client", "client"), node("hub", "hub"), node("analyst", "workspace-agent"), node("hub", "hub")],
      [edge("web-client", "hub"), edge("hub", "analyst"), edge("hub", "ghost")],
    );
    expect(Graph.nodeCount(built.graph)).toBe(3); // the duplicate hub id keeps the first node
    expect(Graph.edgeCount(built.graph)).toBe(2);
    expect(built.dropped).toEqual([edge("hub", "ghost")]);
    expect(Graph.isAcyclic(built.graph)).toBe(true);
  });

  it("answers reachability and delegation targets from the hub", () => {
    const built = buildTopologyGraph(
      [node("web-client", "client"), node("hub", "hub"), node("analyst"), node("acme"), node("island")],
      [edge("web-client", "hub"), edge("hub", "analyst"), edge("hub", "acme")],
    );
    expect(reachableFrom(built, "web-client").sort()).toEqual(["acme", "analyst", "hub", "web-client"]);
    expect(delegationTargets(built).sort()).toEqual(["acme", "analyst"]);
    expect(reachableFrom(built, "island")).toEqual(["island"]);
    expect(reachableFrom(built, "missing")).toEqual([]);
  });

  it.effect("getTopology output round-trips through the graph: every peer is reachable from every client", () =>
    Effect.gen(function* () {
      const mesh = createMeshStore({ dataDir });
      yield* call(() => mesh.upsertPeer(makePeer("acme-research")));
      const topology = yield* call(() => mesh.getTopology());
      const built = buildTopologyGraph(topology.nodes, topology.edges);
      expect(built.dropped).toEqual([]);
      expect(Graph.nodeCount(built.graph)).toBe(topology.nodes.length);
      expect(Graph.edgeCount(built.graph)).toBe(topology.edges.length);
      expect(delegationTargets(built)).toEqual(expect.arrayContaining(["analyst", "verifier", "acme-research"]));
    }),
  );
});
