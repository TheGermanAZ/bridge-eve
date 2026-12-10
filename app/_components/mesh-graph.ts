import type {
  MeshTopology,
  ProtocolEnvelope,
  ProtocolKind,
  RegisteredPeer,
  TopologyEdge,
  TopologyNode,
} from "@/lib/contracts";

/**
 * Telecom-schematic layout for the mesh: clients on the left, the hub and workspace agents inside a
 * dashed workspace trust zone, external peers outside it. Every trace is orthogonal (H/V segments
 * only) and every bent trace gets its own vertical lane, so traces never run on top of each other.
 * Coordinates are SVG user units in a fixed-width viewBox; the height grows with the peer count.
 */
export const GRAPH_WIDTH = 800;
const MIN_HEIGHT = 296;

const CLIENT = { x: 16, w: 136, h: 42, pitch: 95 } as const;
const HUB = { x: 250, y: 70, w: 118, minH: 150, portInset: 30 } as const;
const WORKSPACE = { x: 458, w: 134, h: 52 } as const;
const EXTERNAL = { x: 640, w: 146, h: 52 } as const;
const ROW = { top: 30, pitch: 94 } as const;
/** Rows above this are reserved for the legend in the right-hand gutter. */
const FIRST_EXTERNAL_ROW = 2;

export const TRUST_ZONE = { x: 194, y: 8, right: 616 } as const;
export const LEGEND_ORIGIN = { x: 644, y: 20 } as const;
const CLIENT_LANES = { min: 162, max: 236 } as const;
const PEER_LANES = { min: 378, max: 446 } as const;
/** Monospace pin labels at 11.5px advance roughly 6.9 units per character. */
export const PIN_CHAR_W = 6.9;
const PIN_MAX_CHARS = 28;

export type GraphNodeRole = "client" | "hub" | "workspace-agent" | "external-a2a";

export interface HubPort {
  readonly side: "left" | "right";
  readonly y: number;
  readonly label: string;
}

export interface GraphNode extends TopologyNode {
  /** Top-left corner. */
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly cx: number;
  readonly cy: number;
  readonly peer?: RegisteredPeer;
  readonly name: string;
  readonly role: string;
  /** For external peers, the host the trust-zone hop goes to. */
  readonly host?: string;
  readonly external: boolean;
  readonly ports: readonly HubPort[];
}

export interface PinLabel {
  readonly text: string;
  readonly x: number;
  readonly y: number;
}

export interface GraphEdge extends TopologyEdge {
  readonly id: string;
  readonly d: string;
  readonly pin: PinLabel;
  /** Set when the trace crosses the trust-zone boundary: where the ctx.ask gate sits. */
  readonly gate?: { readonly x: number; readonly y: number };
}

export interface MeshGraph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly byId: ReadonlyMap<string, GraphNode>;
  readonly width: number;
  readonly height: number;
}

const DEFAULT_NODES: readonly TopologyNode[] = [
  { id: "acp-client", label: "Zed · ACP", kind: "client", protocols: ["acp"], status: "online" },
  { id: "mcp-client", label: "IDE · MCP", kind: "client", protocols: ["mcp"], status: "online" },
  { id: "web-client", label: "Browser", kind: "client", protocols: ["web"], status: "online" },
  { id: "hub", label: "hub", kind: "hub", protocols: ["web", "acp", "mcp", "a2a", "remote-eve"], status: "online" },
  { id: "analyst", label: "analyst", kind: "workspace-agent", protocols: ["remote-eve", "a2a"], status: "local-built-in" },
  { id: "verifier", label: "verifier", kind: "workspace-agent", protocols: ["remote-eve", "a2a"], status: "local-built-in" },
];

const CLIENT_ORDER: readonly ProtocolKind[] = ["acp", "mcp", "web", "a2a", "remote-eve"];

const CLIENT_ROLE: Record<ProtocolKind, string> = {
  acp: "ACP client",
  mcp: "MCP client",
  web: "Web chat",
  a2a: "A2A client",
  "remote-eve": "Remote-Eve client",
};

/** The front door each client lane knocks on, as printed on the schematic. */
export const CLIENT_PIN: Record<ProtocolKind, string> = {
  acp: "eve acp --url",
  mcp: "/eve/hub/mcp",
  web: "/eve/hub/v1",
  a2a: "/eve/hub/v1/a2a",
  "remote-eve": "/eve/hub/v1",
};

export const AGENT_CARD_PIN = "/.well-known/agent-card.json";

const PORT_LABEL: Record<ProtocolKind, string> = {
  acp: "ACP",
  mcp: "MCP",
  web: "Web",
  a2a: "A2A",
  "remote-eve": "Remote",
};

function displayName(node: TopologyNode): string {
  return node.kind === "client" ? (node.label.split(" · ")[0] ?? node.label) : node.label;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function hostOf(raw: string): string {
  try {
    const url = new URL(raw, "http://placeholder.local");
    return url.hostname === "placeholder.local" ? url.pathname : url.hostname;
  } catch {
    return raw;
  }
}

function portYs(count: number, top: number, height: number): number[] {
  if (count <= 0) return [];
  if (count === 1) return [top + height / 2];
  const step = (height - 2 * HUB.portInset) / (count - 1);
  return Array.from({ length: count }, (_, i) => top + HUB.portInset + step * i);
}

interface Bend {
  readonly y0: number;
  readonly y1: number;
}

/**
 * Picks a vertical lane per left-to-right trace so traces nest instead of crossing. Traces that
 * climb take lanes further right the lower they start; traces that descend take lanes further right
 * the higher they start. Straight traces need no lane.
 */
export function assignLanes(bends: readonly Bend[], min: number, max: number): (number | null)[] {
  const up = bends.map((b, i) => ({ b, i })).filter(({ b }) => b.y1 < b.y0);
  const down = bends
    .map((b, i) => ({ b, i }))
    .filter(({ b }) => b.y1 > b.y0)
    .reverse();
  const order = [...up, ...down];
  const lanes: (number | null)[] = bends.map(() => null);
  order.forEach(({ i }, rank) => {
    lanes[i] = Math.round(min + ((max - min) * (rank + 1)) / (order.length + 1));
  });
  return lanes;
}

function orthogonal(x0: number, y0: number, lane: number | null, y1: number, x1: number): string {
  if (lane === null || y0 === y1) return `M${x0} ${y0} H${x1}`;
  return `M${x0} ${y0} H${lane} V${y1} H${x1}`;
}

function clientLane(node: TopologyNode): ProtocolKind {
  return node.protocols[0] ?? "web";
}

/**
 * Merges the hub's reported topology with the live peer registry and lays it out as a schematic.
 * Without a topology response the graph falls back to the known workspace shape, so the canvas
 * never renders empty while the hub is starting.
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

  const clients = base
    .filter((n) => n.kind === "client")
    .sort((a, b) => CLIENT_ORDER.indexOf(clientLane(a)) - CLIENT_ORDER.indexOf(clientLane(b)));
  const hubNode = base.find((n) => n.kind === "hub")!;
  const right = [
    ...base.filter((n) => n.kind === "workspace-agent"),
    ...base.filter((n) => n.kind === "external-a2a"),
  ];

  // Rows on the right; external peers skip the legend rows.
  let row = 0;
  const rightRows = right.map((n) => {
    if (n.kind === "external-a2a") row = Math.max(row, FIRST_EXTERNAL_ROW);
    return row++;
  });

  const portCount = Math.max(clients.length, right.length, 1);
  const hubH = Math.max(HUB.minH, 2 * HUB.portInset + (portCount - 1) * 45);

  const clientNodes: GraphNode[] = clients.map((n, i) => {
    const y = ROW.top + i * CLIENT.pitch;
    return {
      ...n,
      x: CLIENT.x,
      y,
      w: CLIENT.w,
      h: CLIENT.h,
      cx: CLIENT.x + CLIENT.w / 2,
      cy: y + CLIENT.h / 2,
      name: truncate(displayName(n), 15),
      role: CLIENT_ROLE[clientLane(n)],
      external: false,
      ports: [],
    };
  });

  const rightNodes: GraphNode[] = right.map((n, i) => {
    const external = n.kind === "external-a2a";
    const box = external ? EXTERNAL : WORKSPACE;
    const y = ROW.top + rightRows[i]! * ROW.pitch;
    const peer = peerBySlug.get(n.id);
    return {
      ...n,
      x: box.x,
      y,
      w: box.w,
      h: box.h,
      cx: box.x + box.w / 2,
      cy: y + box.h / 2,
      peer,
      name: truncate(displayName(n), external ? 16 : 14),
      role: external ? "partner peer" : truncate(peer?.generatedToolName ?? "workspace agent", 17),
      host: external && peer ? truncate(hostOf(peer.rpcUrl), 18) : undefined,
      external,
      ports: [],
    };
  });

  const leftPorts = portYs(clientNodes.length, HUB.y, hubH);
  const rightPorts = portYs(rightNodes.length, HUB.y, hubH);
  const protocolTo = (node: GraphNode): ProtocolKind =>
    node.peer?.protocol ?? (node.external ? "a2a" : (node.protocols.includes("a2a") ? "a2a" : (node.protocols[0] ?? "a2a")));

  const hub: GraphNode = {
    ...hubNode,
    x: HUB.x,
    y: HUB.y,
    w: HUB.w,
    h: hubH,
    cx: HUB.x + HUB.w / 2,
    cy: HUB.y + hubH / 2,
    name: "hub",
    role: "coordinator",
    external: false,
    ports: [
      ...clientNodes.map((c, i) => ({ side: "left" as const, y: leftPorts[i]!, label: PORT_LABEL[clientLane(c)] })),
      ...rightNodes.map((r, i) => ({ side: "right" as const, y: rightPorts[i]!, label: PORT_LABEL[protocolTo(r)] })),
    ],
  };

  const nodes = [...clientNodes, hub, ...rightNodes];
  const byId = new Map(nodes.map((n) => [n.id, n]));

  // Reported edges keep their protocol and label; missing client/peer links are filled in.
  const reportedEdges = (topology?.edges ?? []).filter((e) => byId.has(e.from) && byId.has(e.to));
  const reportedFor = (a: string, b: string) =>
    reportedEdges.find((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a));

  const clientLanes = assignLanes(
    clientNodes.map((c, i) => ({ y0: c.cy, y1: leftPorts[i]! })),
    CLIENT_LANES.min,
    CLIENT_LANES.max,
  );
  const peerLanes = assignLanes(
    rightNodes.map((r, i) => ({ y0: rightPorts[i]!, y1: r.cy })),
    PEER_LANES.min,
    PEER_LANES.max,
  );

  const edges: GraphEdge[] = [];
  clientNodes.forEach((client, i) => {
    const lane = clientLane(client);
    const reportedEdge = reportedFor(client.id, hub.id);
    const protocol = reportedEdge?.protocol ?? lane;
    edges.push({
      from: client.id,
      to: hub.id,
      protocol,
      label: reportedEdge?.label ?? lane,
      active: reportedEdge?.active ?? true,
      id: `${client.id}->${hub.id}`,
      d: orthogonal(client.x + client.w, client.cy, clientLanes[i]!, leftPorts[i]!, hub.x),
      pin: { text: CLIENT_PIN[protocol], x: client.x + client.w + 4, y: client.cy - 8 },
    });
  });
  rightNodes.forEach((node, i) => {
    const reportedEdge = reportedFor(hub.id, node.id);
    const protocol = reportedEdge?.protocol ?? protocolTo(node);
    const lane = peerLanes[i] ?? null;
    const portY = rightPorts[i]!;
    const d = orthogonal(hub.x + hub.w, portY, lane, node.cy, node.x);
    const pin: PinLabel = node.external
      ? {
          text: AGENT_CARD_PIN,
          // Below the trace, clear of the lane and of the gate diamond at the zone boundary.
          x: Math.min((lane ?? hub.x + hub.w) + 6, TRUST_ZONE.right - 18 - AGENT_CARD_PIN.length * PIN_CHAR_W),
          y: node.cy + 20,
        }
      : {
          text: truncate(`/eve/${node.id}/a2a`, PIN_MAX_CHARS - 4),
          x: node.x,
          y: node.y + node.h + 16,
        };
    edges.push({
      from: hub.id,
      to: node.id,
      protocol,
      label: reportedEdge?.label ?? node.peer?.generatedToolName ?? protocol,
      active: reportedEdge?.active ?? node.status !== "unreachable",
      id: `${hub.id}->${node.id}`,
      d,
      pin,
      ...(node.external ? { gate: { x: TRUST_ZONE.right, y: node.cy } } : {}),
    });
  });

  const bottoms = [
    ...clientNodes.map((n) => n.y + n.h + 30),
    hub.y + hub.h + 30,
    ...rightNodes.map((n) => n.y + n.h + 36),
  ];
  const height = Math.max(MIN_HEIGHT, ...bottoms);

  return { nodes, edges, byId, width: GRAPH_WIDTH, height };
}

/** Lanes a node takes part in, for dimming under the protocol filter. */
export function nodeLanes(graph: MeshGraph, node: GraphNode): ReadonlySet<ProtocolKind> {
  const lanes = new Set<ProtocolKind>();
  for (const e of graph.edges) if (e.from === node.id || e.to === node.id) lanes.add(e.protocol);
  return lanes;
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

/** Maps one envelope to the traces it crossed, in order, so a hop can animate across the hub. */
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
    // A hub-local envelope (e.g. MCP tool call answered by the hub): pulse the ingress trace.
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

export function findEdge(graph: MeshGraph, a: string, b: string): GraphEdge | undefined {
  return graph.edges.find((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a));
}

/** Envelopes that crossed a given trace, newest first (input order is preserved). */
export function envelopesOnEdge(
  graph: MeshGraph,
  edgeId: string,
  envelopes: readonly ProtocolEnvelope[],
): ProtocolEnvelope[] {
  return envelopes.filter((e) => routeEnvelope(graph, e).some((s) => s.edgeId === edgeId));
}
