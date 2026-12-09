import type {
  MeshTopology,
  ProtocolEnvelope,
  ProtocolKind,
  RegisteredPeer,
  TopologyEdge,
  TopologyNode,
} from "@/lib/contracts";

export const GRAPH_WIDTH = 1000;
export const GRAPH_HEIGHT = 440;
export const NODE_W = 168;
export const NODE_H = 52;
const HUB_W = 188;
const HUB_H = 72;

const COLUMN_X = { client: 118, hub: 500, right: 868 } as const;

export interface GraphNode extends TopologyNode {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly peer?: RegisteredPeer;
  readonly subtitle: string;
}

export interface GraphEdge extends TopologyEdge {
  readonly id: string;
  readonly d: string;
}

export interface MeshGraph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly byId: ReadonlyMap<string, GraphNode>;
}

const DEFAULT_NODES: readonly TopologyNode[] = [
  { id: "web-client", label: "Web dashboard", kind: "client", protocols: ["web"], status: "online" },
  { id: "acp-client", label: "Zed · ACP", kind: "client", protocols: ["acp"], status: "online" },
  { id: "mcp-client", label: "Claude Code · MCP", kind: "client", protocols: ["mcp"], status: "online" },
  { id: "hub", label: "Federation hub", kind: "hub", protocols: ["web", "acp", "mcp", "a2a", "remote-eve"], status: "online" },
  { id: "analyst", label: "analyst", kind: "workspace-agent", protocols: ["remote-eve", "a2a"], status: "local-built-in" },
  { id: "verifier", label: "verifier", kind: "workspace-agent", protocols: ["remote-eve", "a2a"], status: "local-built-in" },
];

function subtitleFor(node: TopologyNode, peer: RegisteredPeer | undefined): string {
  if (peer) return peer.generatedToolName;
  switch (node.kind) {
    case "client":
      return node.protocols.join(" · ");
    case "hub":
      return "coordinator · /eve/hub";
    case "workspace-agent":
      return "A2A + OIDC";
    case "external-a2a":
      return "external A2A";
  }
}

function spread(count: number, top = 64, bottom = GRAPH_HEIGHT - 64): number[] {
  if (count <= 0) return [];
  if (count === 1) return [(top + bottom) / 2];
  const gap = (bottom - top) / (count - 1);
  return Array.from({ length: count }, (_, i) => top + gap * i);
}

function curve(from: GraphNode, to: GraphNode): string {
  const leftToRight = from.x <= to.x;
  const x1 = from.x + (leftToRight ? from.w / 2 : -from.w / 2);
  const x2 = to.x + (leftToRight ? -to.w / 2 : to.w / 2);
  const mid = (x1 + x2) / 2;
  return `M ${x1} ${from.y} C ${mid} ${from.y}, ${mid} ${to.y}, ${x2} ${to.y}`;
}

/**
 * Merges the hub's reported topology with the live peer registry and lays it out in three
 * columns: clients → hub → agents/peers. Without a topology response the graph falls back to the
 * known workspace shape, so the canvas never renders empty while the hub is starting.
 */
export function buildGraph(topology: MeshTopology | null, peers: readonly RegisteredPeer[]): MeshGraph {
  const reported = topology?.nodes ?? [];
  const base: TopologyNode[] = reported.length > 0 ? [...reported] : [...DEFAULT_NODES];
  if (!base.some((n) => n.kind === "hub")) base.push(DEFAULT_NODES[3]!);

  const peerBySlug = new Map(peers.map((p) => [p.slug, p]));
  for (const peer of peers) {
    if (base.some((n) => n.id === peer.slug)) continue;
    base.push({
      id: peer.slug,
      label: peer.name || peer.slug,
      kind: peer.status === "local-built-in" ? "workspace-agent" : "external-a2a",
      protocols: [peer.protocol],
      status: peer.status,
    });
  }

  const clients = base.filter((n) => n.kind === "client");
  const hub = base.find((n) => n.kind === "hub")!;
  const right = [
    ...base.filter((n) => n.kind === "workspace-agent"),
    ...base.filter((n) => n.kind === "external-a2a"),
  ];

  const nodes: GraphNode[] = [];
  const clientYs = spread(clients.length, 92, GRAPH_HEIGHT - 92);
  clients.forEach((n, i) =>
    nodes.push({ ...n, x: COLUMN_X.client, y: clientYs[i]!, w: NODE_W, h: NODE_H, subtitle: subtitleFor(n, undefined) }),
  );
  nodes.push({
    ...hub,
    x: COLUMN_X.hub,
    y: GRAPH_HEIGHT / 2,
    w: HUB_W,
    h: HUB_H,
    subtitle: subtitleFor(hub, undefined),
  });
  const rightYs = spread(right.length, right.length > 5 ? 40 : 64, GRAPH_HEIGHT - (right.length > 5 ? 40 : 64));
  const compact = right.length > 6;
  right.forEach((n, i) => {
    const peer = peerBySlug.get(n.id);
    nodes.push({
      ...n,
      x: COLUMN_X.right,
      y: rightYs[i]!,
      w: NODE_W,
      h: compact ? 40 : NODE_H,
      peer,
      subtitle: subtitleFor(n, peer),
    });
  });

  const byId = new Map(nodes.map((n) => [n.id, n]));

  const rawEdges: TopologyEdge[] = (topology?.edges ?? []).filter((e) => byId.has(e.from) && byId.has(e.to));
  const hasEdge = (a: string, b: string) => rawEdges.some((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a));
  for (const client of clients) {
    if (!hasEdge(client.id, hub.id)) {
      rawEdges.push({
        from: client.id,
        to: hub.id,
        protocol: client.protocols[0] ?? "web",
        label: client.protocols[0] ?? "web",
        active: true,
      });
    }
  }
  for (const agent of right) {
    if (!hasEdge(hub.id, agent.id)) {
      const protocol = peerBySlug.get(agent.id)?.protocol ?? agent.protocols[0] ?? "a2a";
      rawEdges.push({ from: hub.id, to: agent.id, protocol, label: protocol, active: agent.status !== "unreachable" });
    }
  }

  const edges: GraphEdge[] = rawEdges.map((e, i) => ({
    ...e,
    id: `${e.from}->${e.to}#${e.protocol}#${i}`,
    d: curve(byId.get(e.from)!, byId.get(e.to)!),
  }));

  return { nodes, edges, byId };
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/^client[-_:]?|[-_:]?client$/, "").replace(/[^a-z0-9]+/g, "");
}

const CLIENT_PROTOCOLS: readonly ProtocolKind[] = ["web", "acp", "mcp", "a2a"];

function matchNode(graph: MeshGraph, ref: string | undefined): GraphNode | undefined {
  if (!ref) return undefined;
  const direct = graph.byId.get(ref);
  if (direct) return direct;
  const needle = normalize(ref);
  if (!needle) return undefined;
  return (
    graph.nodes.find((n) => normalize(n.id) === needle || normalize(n.label) === needle) ??
    graph.nodes.find((n) => n.peer && (normalize(n.peer.rpcUrl).includes(needle) || needle.includes(normalize(n.id)))) ??
    graph.nodes.find((n) => needle.includes(normalize(n.id)) && normalize(n.id).length >= 3)
  );
}

export interface HopSegment {
  readonly edgeId: string;
  /** Travel from edge.to back to edge.from (a response, or a reported edge drawn the other way). */
  readonly reverse: boolean;
  readonly arriveAt: string;
}

/** Maps one envelope to the edges it crossed, in order, so a hop can animate across the hub. */
export function routeEnvelope(graph: MeshGraph, envelope: ProtocolEnvelope): HopSegment[] {
  const hub = graph.nodes.find((n) => n.kind === "hub");
  if (!hub) return [];
  let source = matchNode(graph, envelope.source);
  let target = matchNode(graph, envelope.target);

  if (!source && CLIENT_PROTOCOLS.includes(envelope.protocol)) {
    source = graph.nodes.find((n) => n.kind === "client" && n.protocols.includes(envelope.protocol));
  }
  source ??= hub;
  target ??= hub;
  if (source.id === target.id) {
    // A hub-local envelope (e.g. MCP tool call answered by the hub): pulse the ingress edge.
    const client = graph.nodes.find((n) => n.kind === "client" && n.protocols.includes(envelope.protocol));
    if (!client) return [];
    source = client;
  }

  const legs: [GraphNode, GraphNode][] =
    source.kind !== "hub" && target.kind !== "hub" && !findEdge(graph, source.id, target.id)
      ? [
          [source, hub],
          [hub, target],
        ]
      : [[source, target]];

  const segments: HopSegment[] = [];
  for (const [from, to] of legs) {
    const edge = findEdge(graph, from.id, to.id);
    if (!edge) continue;
    segments.push({ edgeId: edge.id, reverse: edge.from !== from.id, arriveAt: to.id });
  }
  return segments;
}

function findEdge(graph: MeshGraph, a: string, b: string): GraphEdge | undefined {
  return graph.edges.find((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a));
}
