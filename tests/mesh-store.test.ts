import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MeshTopology } from "../lib/contracts";
import { createMeshStore } from "../lib/mesh-store";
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

function nodeFor(topology: MeshTopology, name: string) {
  return topology.nodes.find((node) => node.id === name || node.id.endsWith(`:${name}`) || node.label.toLowerCase() === name);
}

describe("createMeshStore (local backend)", () => {
  it("uses the local backend when no Blob token is set", () => {
    expect(store().backend()).toBe("local");
  });

  it("writes only inside the configured dataDir", async () => {
    const mesh = store();
    await mesh.upsertPeer(makePeer("acme-research"));
    await mesh.appendEnvelope(makeEnvelope());
    expect((await readdir(dataDir, { recursive: true })).length).toBeGreaterThan(0);
  });
});

describe("peers", () => {
  it("seeds the built-in analyst and verifier workspace peers on first read", async () => {
    const peers = await store().listPeers();
    const builtIns = peers.filter((peer) => peer.status === "local-built-in").map((peer) => peer.slug);
    expect(builtIns).toEqual(expect.arrayContaining(["analyst", "verifier"]));
    for (const peer of peers) {
      expect(peer.generatedToolName).toMatch(/^[a-z0-9_]+$/);
      expect(peer.card.name.length).toBeGreaterThan(0);
    }
  });

  it("upserts a new peer and returns it", async () => {
    const mesh = store();
    const peer = makePeer("acme-research");
    expect(await mesh.upsertPeer(peer)).toMatchObject({ slug: "acme-research", rpcUrl: peer.rpcUrl });
    const slugs = (await mesh.listPeers()).map((entry) => entry.slug);
    expect(slugs).toContain("acme-research");
  });

  it("replaces a peer with the same slug instead of duplicating it", async () => {
    const mesh = store();
    await mesh.upsertPeer(makePeer("acme-research", { status: "online" }));
    await mesh.upsertPeer(makePeer("acme-research", { status: "unreachable", name: "Acme v2" }));
    const matches = (await mesh.listPeers()).filter((peer) => peer.slug === "acme-research");
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ status: "unreachable", name: "Acme v2" });
  });

  it("removes a peer once and reports whether anything was removed", async () => {
    const mesh = store();
    await mesh.upsertPeer(makePeer("acme-research"));
    expect(await mesh.removePeer("acme-research")).toBe(true);
    expect((await mesh.listPeers()).map((peer) => peer.slug)).not.toContain("acme-research");
    expect(await mesh.removePeer("acme-research")).toBe(false);
    expect(await mesh.removePeer("never-registered")).toBe(false);
  });

  it("persists peers across store instances on the same dataDir", async () => {
    await store().upsertPeer(makePeer("persisted-peer"));
    const reopened = await store().listPeers();
    expect(reopened.map((peer) => peer.slug)).toContain("persisted-peer");
  });

  it("does not leak peers between isolated data directories", async () => {
    await store().upsertPeer(makePeer("only-here"));
    const otherDir = await mkdtemp(join(tmpdir(), "bridge-eve-mesh-other-"));
    try {
      const other = await createMeshStore({ dataDir: otherDir }).listPeers();
      expect(other.map((peer) => peer.slug)).not.toContain("only-here");
    } finally {
      await rm(otherDir, { recursive: true, force: true });
    }
  });

  it("keeps every peer when upserts race", async () => {
    const mesh = store();
    const slugs = Array.from({ length: 8 }, (_, index) => `racer-${index}`);
    await Promise.all(slugs.map((slug) => mesh.upsertPeer(makePeer(slug))));
    const stored = (await mesh.listPeers()).map((peer) => peer.slug);
    expect(stored).toEqual(expect.arrayContaining(slugs));
  });
});

describe("protocol envelopes", () => {
  it("seeds sample envelopes, all clearly marked isSample", async () => {
    const envelopes = await store().listEnvelopes();
    expect(envelopes.length).toBeGreaterThan(0);
    for (const envelope of envelopes) expect(envelope.isSample).toBe(true);
    // The seed should show the mesh's protocol mix, not a single protocol.
    expect(new Set(envelopes.map((envelope) => envelope.protocol)).size).toBeGreaterThan(1);
  });

  it("records an appended envelope verbatim", async () => {
    const mesh = store();
    const envelope = makeEnvelope({
      protocol: "mcp",
      method: "tools/call",
      status: "awaiting_approval",
      forwardedPrincipal: false,
      payloadPreview: { tool: "agent_start" },
    });
    expect(await mesh.appendEnvelope(envelope)).toEqual(envelope);
    const found = (await mesh.listEnvelopes()).find((entry) => entry.envelopeId === envelope.envelopeId);
    expect(found).toEqual(envelope);
  });

  it("honors the limit", async () => {
    const mesh = store();
    for (let index = 0; index < 5; index += 1) await mesh.appendEnvelope(makeEnvelope());
    expect((await mesh.listEnvelopes(2)).length).toBeLessThanOrEqual(2);
  });

  it("returns the most recent envelopes first when limited", async () => {
    const mesh = store();
    const older = makeEnvelope({ timestamp: "2026-12-08T10:00:00.000Z" });
    const newer = makeEnvelope({ timestamp: "2026-12-08T11:00:00.000Z" });
    await mesh.appendEnvelope(older);
    await mesh.appendEnvelope(newer);
    const ids = (await mesh.listEnvelopes(1)).map((entry) => entry.envelopeId);
    expect(ids).toEqual([newer.envelopeId]);
  });

  it("keeps every envelope when appends race", async () => {
    const mesh = store();
    const batch = Array.from({ length: 10 }, () => makeEnvelope());
    await Promise.all(batch.map((envelope) => mesh.appendEnvelope(envelope)));
    const ids = new Set((await mesh.listEnvelopes(500)).map((entry) => entry.envelopeId));
    for (const envelope of batch) expect(ids.has(envelope.envelopeId)).toBe(true);
  });
});

describe("topology graph", () => {
  it("connects the hub to its workspace specialists", async () => {
    const topology = await store().getTopology();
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
  });

  it("adds an external A2A node and edge for a registered peer, and drops them on removal", async () => {
    const mesh = store();
    await mesh.upsertPeer(makePeer("acme-research"));
    const withPeer = await mesh.getTopology();
    const peerNode = withPeer.nodes.find((node) => node.kind === "external-a2a" && node.id.includes("acme-research"));
    expect(peerNode).toBeDefined();
    expect(peerNode!.protocols).toContain("a2a");
    expect(withPeer.edges.some((edge) => edge.to === peerNode!.id && edge.protocol === "a2a")).toBe(true);
    expect(withPeer.peers.map((peer) => peer.slug)).toContain("acme-research");

    await mesh.removePeer("acme-research");
    const without = await mesh.getTopology();
    expect(without.nodes.some((node) => node.id === peerNode!.id)).toBe(false);
    expect(without.edges.some((edge) => edge.from === peerNode!.id || edge.to === peerNode!.id)).toBe(false);
  });

  it("mirrors peer status on the node", async () => {
    const mesh = store();
    await mesh.upsertPeer(makePeer("flaky-peer", { status: "unreachable" }));
    const node = (await mesh.getTopology()).nodes.find((entry) => entry.id.includes("flaky-peer"));
    expect(node?.status).toBe("unreachable");
  });

  it("only has edges between known nodes and unique node ids", async () => {
    const mesh = store();
    await mesh.upsertPeer(makePeer("acme-research"));
    await mesh.upsertPeer(makePeer("fx-desk"));
    const topology = await mesh.getTopology();
    const ids = topology.nodes.map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const edge of topology.edges) {
      expect(ids, `edge ${edge.from} -> ${edge.to}`).toContain(edge.from);
      expect(ids, `edge ${edge.from} -> ${edge.to}`).toContain(edge.to);
    }
  });

  it("routes every client surface into the hub", async () => {
    const topology = await store().getTopology();
    const hub = nodeFor(topology, "hub")!;
    const clients = topology.nodes.filter((node) => node.kind === "client");
    for (const client of clients) {
      expect(topology.edges.some((edge) => edge.from === client.id && edge.to === hub.id), `${client.id} -> hub`).toBe(true);
    }
  });
});
