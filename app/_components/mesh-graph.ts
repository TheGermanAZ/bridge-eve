import { BRIDGE_ROUTES } from "../../lib/contracts";
import type {
  EnvelopeStatus,
  MeshTopology,
  ProtocolEnvelope,
  ProtocolKind,
  RegisteredPeer,
  TopologyNode,
  TopologyNodeKind,
} from "@/lib/contracts";

/**
 * The mesh as the flow view draws it: clients on the left, the hub and its workspace agents inside
 * one hairline trust zone, external A2A peers outside it. `buildMesh` merges the hub's reported
 * topology with the live peer registry; `layoutFlow` places it as cubic strands for a given frame;
 * `routeEnvelope` maps an envelope onto the strands it crossed.
 *
 * Pure and browser-safe: no React, no DOM, no clock reads.
 */

// ---------------------------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------------------------

export interface MeshNode {
  readonly id: string;
  readonly label: string;
  /** One quiet line under the name: a front door, a skill list or a host. */
  readonly meta: string;
  /** Meta is a path, command or host, so it sets in the code face. */
  readonly metaMono: boolean;
  readonly kind: TopologyNodeKind;
  readonly status: TopologyNode["status"];
  readonly protocols: readonly ProtocolKind[];
  readonly peer?: RegisteredPeer;
}

export interface MeshEdge {
  /** `from>to` */
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly protocol: ProtocolKind;
  /** The hop leaves the workspace trust zone, so a ctx.ask gate sits where it crosses. */
  readonly external: boolean;
}

export interface MeshModel {
  readonly nodes: readonly MeshNode[];
  readonly edges: readonly MeshEdge[];
  readonly byId: ReadonlyMap<string, MeshNode>;
  readonly clients: readonly MeshNode[];
  readonly hub: MeshNode;
  readonly workspace: readonly MeshNode[];
  readonly external: readonly MeshNode[];
}

const CLIENT_ORDER: readonly ProtocolKind[] = ["web", "mcp", "a2a", "acp", "remote-eve"];

/** The front door each client knocks on. */
export const CLIENT_DOOR: Record<ProtocolKind, string> = {
  web: "/eve/hub/v1",
  mcp: BRIDGE_ROUTES.hubMcp,
  a2a: BRIDGE_ROUTES.hubA2A,
  acp: "eve acp --url /eve/hub",
  "remote-eve": "/eve/hub/v1",
};

/** What the hub reports when it is up; shown while it is still starting so the frame is never empty. */
const EXPECTED_NODES: readonly TopologyNode[] = [
  { id: "web-client", label: "Web dashboard", kind: "client", protocols: ["web"], status: "online" },
  { id: "mcp-client", label: "MCP clients", kind: "client", protocols: ["mcp"], status: "online" },
  { id: "a2a-client", label: "A2A callers", kind: "client", protocols: ["a2a"], status: "online" },
  { id: "acp-client", label: "ACP editors", kind: "client", protocols: ["acp"], status: "online" },
  { id: "hub", label: "Federation hub", kind: "hub", protocols: ["web", "mcp", "a2a", "acp", "remote-eve"], status: "online" },
  { id: "analyst", label: "analyst", kind: "workspace-agent", protocols: ["remote-eve", "a2a"], status: "local-built-in" },
  { id: "verifier", label: "verifier", kind: "workspace-agent", protocols: ["remote-eve", "a2a"], status: "local-built-in" },
];

function hostOf(raw: string): string {
  try {
    const url = new URL(raw, "http://placeholder.local");
    return url.hostname === "placeholder.local" ? url.pathname : url.hostname;
  } catch {
    return raw;
  }
}

function laneOf(node: TopologyNode): ProtocolKind {
  return node.protocols[0] ?? "web";
}

/** The hub node's subtitle: which model it actually runs on. */
export function hubModelLabel(topology: Pick<MeshTopology, "hubModel" | "hubModelId"> | null | undefined): string {
  switch (topology?.hubModel) {
    case "offline-demo":
      return "offline demo model";
    case "anthropic":
      return `${topology.hubModelId ?? "Claude"} via Anthropic API`;
    default:
      return "auto() via AI Gateway";
  }
}

function describe(
  node: TopologyNode,
  peer: RegisteredPeer | undefined,
  topology: MeshTopology | null,
): Pick<MeshNode, "label" | "meta" | "metaMono"> {
  switch (node.kind) {
    case "client":
      return { label: node.label, meta: CLIENT_DOOR[laneOf(node)], metaMono: true };
    case "hub":
      return {
        label: node.label || "Federation hub",
        meta: hubModelLabel(topology),
        metaMono: false,
      };
    case "workspace-agent": {
      const skills = peer?.card.skills.map((s) => s.id) ?? [];
      return { label: node.id, meta: skills.length > 0 ? skills.join(" · ") : "workspace agent", metaMono: false };
    }
    case "external-a2a": {
      const host = peer ? hostOf(peer.rpcUrl) : node.id;
      const version = peer?.card.version;
      return {
        label: peer?.card.name || node.label || node.id,
        meta: version ? `${host} · ${version}` : host,
        metaMono: false,
      };
    }
  }
}

/**
 * Merges the hub's topology with the peer registry. Without a topology response the model falls
 * back to the shape the hub always reports (four clients, the hub, analyst and verifier).
 */
export function buildMesh(topology: MeshTopology | null, peers: readonly RegisteredPeer[]): MeshModel {
  const reported = topology?.nodes ?? [];
  const base: TopologyNode[] = reported.length > 0 ? [...reported] : [...EXPECTED_NODES];
  if (!base.some((n) => n.kind === "hub")) base.push(EXPECTED_NODES[4]!);
  const peerBySlug = new Map(peers.map((p) => [p.slug, p]));
  for (const peer of peers) {
    if (base.some((n) => n.id === peer.slug)) continue;
    base.push({
      id: peer.slug,
      label: peer.card.name || peer.name,
      kind: peer.status === "local-built-in" ? "workspace-agent" : "external-a2a",
      protocols: [peer.protocol],
      status: peer.status,
    });
  }

  const nodes: MeshNode[] = base.map((n) => {
    const peer = peerBySlug.get(n.id);
    return { id: n.id, kind: n.kind, status: n.status, protocols: n.protocols, peer, ...describe(n, peer, topology) };
  });
  const clients = nodes
    .filter((n) => n.kind === "client")
    .sort((a, b) => CLIENT_ORDER.indexOf(a.protocols[0] ?? "web") - CLIENT_ORDER.indexOf(b.protocols[0] ?? "web"));
  const hub = nodes.find((n) => n.kind === "hub")!;
  const workspace = nodes.filter((n) => n.kind === "workspace-agent");
  const external = nodes.filter((n) => n.kind === "external-a2a");

  const reportedEdges = topology?.edges ?? [];
  const protocolOf = (from: string, to: string, fallback: ProtocolKind): ProtocolKind =>
    reportedEdges.find((e) => e.from === from && e.to === to)?.protocol ?? fallback;

  const edges: MeshEdge[] = [
    ...clients.map((c) => ({ from: c.id, to: hub.id, protocol: protocolOf(c.id, hub.id, c.protocols[0] ?? "web"), external: false })),
    ...workspace.map((w) => ({ from: hub.id, to: w.id, protocol: protocolOf(hub.id, w.id, w.peer?.protocol ?? "remote-eve"), external: false })),
    ...external.map((x) => ({ from: hub.id, to: x.id, protocol: protocolOf(hub.id, x.id, x.peer?.protocol ?? "a2a"), external: true })),
  ].map((e) => ({ ...e, id: `${e.from}>${e.to}` }));

  const ordered = [...clients, hub, ...workspace, ...external];
  return { nodes: ordered, edges, byId: new Map(ordered.map((n) => [n.id, n])), clients, hub, workspace, external };
}

// ---------------------------------------------------------------------------------------------
// Routing envelopes onto strands
// ---------------------------------------------------------------------------------------------

export interface HopSegment {
  readonly edgeId: string;
  /** Travel from edge.to back to edge.from. */
  readonly reverse: boolean;
  readonly arriveAt: string;
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/^client[-_:]?|[-_:]?client$/, "").replace(/[^a-z0-9]+/g, "");
}

function matchNode(model: MeshModel, ref: string | undefined): MeshNode | undefined {
  if (!ref) return undefined;
  const direct = model.byId.get(ref);
  if (direct) return direct;
  const needle = normalize(ref);
  if (!needle) return undefined;
  return (
    model.nodes.find((n) => normalize(n.id) === needle || normalize(n.label) === needle) ??
    model.nodes.find((n) => n.peer && normalize(n.peer.rpcUrl).includes(needle)) ??
    model.nodes.find((n) => needle.includes(normalize(n.id)) && normalize(n.id).length >= 3)
  );
}

export function findEdge(model: MeshModel, a: string, b: string): MeshEdge | undefined {
  return model.edges.find((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a));
}

/** The strands one envelope crossed, in order; a client-to-agent hop crosses the hub in two legs. */
export function routeEnvelope(model: MeshModel, envelope: Pick<ProtocolEnvelope, "source" | "target" | "protocol">): HopSegment[] {
  const hub = model.hub;
  let source = matchNode(model, envelope.source);
  let target = matchNode(model, envelope.target);
  if (!source) source = model.clients.find((n) => n.protocols.includes(envelope.protocol));
  source ??= hub;
  target ??= hub;
  if (source.id === target.id) {
    const client = model.clients.find((n) => n.protocols.includes(envelope.protocol));
    if (!client || client.id === target.id) return [];
    source = client;
  }
  const legs: [MeshNode, MeshNode][] =
    source.id !== hub.id && target.id !== hub.id && !findEdge(model, source.id, target.id)
      ? [
          [source, hub],
          [hub, target],
        ]
      : [[source, target]];
  const segments: HopSegment[] = [];
  for (const [from, to] of legs) {
    const edge = findEdge(model, from.id, to.id);
    if (edge) segments.push({ edgeId: edge.id, reverse: edge.from !== from.id, arriveAt: to.id });
  }
  return segments;
}

export interface EdgeTraffic {
  /** Envelopes on this strand inside the window. */
  readonly count: number;
}

/** Envelope counts per strand, read from the envelopes themselves. */
export function edgeTraffic(model: MeshModel, envelopes: readonly ProtocolEnvelope[]): ReadonlyMap<string, EdgeTraffic> {
  const counts = new Map<string, number>();
  for (const e of envelopes) {
    for (const s of routeEnvelope(model, e)) counts.set(s.edgeId, (counts.get(s.edgeId) ?? 0) + 1);
  }
  return new Map(model.edges.map((e) => [e.id, { count: counts.get(e.id) ?? 0 }]));
}

const SETTLED: ReadonlySet<EnvelopeStatus> = new Set(["ok", "error"]);

/**
 * Envelopes still waiting at a ctx.ask: `awaiting_approval` with no later ok or error envelope on
 * the same hop. Input is newest first, as the hub lists envelopes.
 */
export function heldEnvelopes(envelopes: readonly ProtocolEnvelope[]): ProtocolEnvelope[] {
  return envelopes.filter((held, i) => {
    if (held.status !== "awaiting_approval") return false;
    return !envelopes
      .slice(0, i)
      .some((later) => later.source === held.source && later.target === held.target && SETTLED.has(later.status));
  });
}

// ---------------------------------------------------------------------------------------------
// Flow layout
// ---------------------------------------------------------------------------------------------

export type Point = readonly [number, number];

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface Curve {
  readonly p0: Point;
  readonly p3: Point;
  /** Horizontal or vertical tangents at both ends. */
  readonly o: "h" | "v";
  readonly len: number;
  /** [t, arc length] samples for constant-speed travel. */
  readonly lut: readonly (readonly [number, number])[];
  /** Where an external strand crosses the zone boundary: the ctx.ask gate. */
  readonly gate?: { readonly x: number; readonly y: number; readonly t: number; readonly s: number };
}

export interface FlowLayout {
  readonly W: number;
  readonly H: number;
  readonly vertical: boolean;
  readonly zone: { readonly x0: number; readonly x1: number; readonly y0: number; readonly y1: number };
  readonly rects: ReadonlyMap<string, Rect>;
  readonly curves: ReadonlyMap<string, Curve>;
}

/** Below this width the flow runs top to bottom. */
export const VERTICAL_BELOW = 700;
/** Room the vertical flow keeps under the zone for the held ctx.ask callout. */
export const ASK_ROOM_VERTICAL = 330;

const LUT_STEPS = 80;

export function controls(c: Pick<Curve, "p0" | "p3" | "o">, off = 0): [Point, Point, Point, Point] {
  const [x0, y0] = c.p0;
  const [x3, y3] = c.p3;
  if (c.o === "h") {
    const dx = (x3 - x0) * 0.5;
    return [[x0, y0], [x0 + dx, y0 + off], [x3 - dx, y3 + off], [x3, y3]];
  }
  const dy = (y3 - y0) * 0.5;
  return [[x0, y0], [x0 + off, y0 + dy], [x3 + off, y3 - dy], [x3, y3]];
}

export function bez(c: Pick<Curve, "p0" | "p3" | "o">, t: number, off = 0): Point {
  const [a, b, cc, d] = controls(c, off);
  const u = 1 - t;
  const at = (i: 0 | 1) => u * u * u * a[i] + 3 * u * u * t * b[i] + 3 * u * t * t * cc[i] + t * t * t * d[i];
  return [at(0), at(1)];
}

export function pathD(c: Pick<Curve, "p0" | "p3" | "o">, off = 0): string {
  const [a, b, cc, d] = controls(c, off);
  const f = (n: number) => n.toFixed(1);
  return `M${f(a[0])} ${f(a[1])}C${f(b[0])} ${f(b[1])} ${f(cc[0])} ${f(cc[1])} ${f(d[0])} ${f(d[1])}`;
}

function lengthTable(c: Pick<Curve, "p0" | "p3" | "o">): { lut: [number, number][]; len: number } {
  const lut: [number, number][] = [[0, 0]];
  let len = 0;
  let prev = bez(c, 0);
  for (let i = 1; i <= LUT_STEPS; i++) {
    const t = i / LUT_STEPS;
    const p = bez(c, t);
    len += Math.hypot(p[0] - prev[0], p[1] - prev[1]);
    prev = p;
    lut.push([t, len]);
  }
  return { lut, len };
}

function lengthAt(c: Pick<Curve, "lut">, t: number): number {
  const i = Math.min(LUT_STEPS - 1, Math.floor(t * LUT_STEPS));
  const [t0, l0] = c.lut[i]!;
  const [t1, l1] = c.lut[i + 1]!;
  return l0 + ((t - t0) / (t1 - t0)) * (l1 - l0);
}

/** The point a share `s` of the way along the strand's length (not its parameter). */
export function pointAtS(c: Curve, s: number): Point {
  const L = Math.max(0, Math.min(1, s)) * c.len;
  let lo = 0;
  let hi = c.lut.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (c.lut[m]![1] < L) lo = m;
    else hi = m;
  }
  const [t0, l0] = c.lut[lo]!;
  const [t1, l1] = c.lut[hi]!;
  return bez(c, t0 + ((L - l0) / (l1 - l0 || 1)) * (t1 - t0));
}

/** Largest t for which `inside(point)` still holds, assuming the strand starts inside. */
function crossing(c: Pick<Curve, "p0" | "p3" | "o">, inside: (p: Point) => boolean): number {
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 30; k++) {
    const m = (lo + hi) / 2;
    if (inside(bez(c, m))) lo = m;
    else hi = m;
  }
  return lo;
}

function spread(n: number, from: number, to: number): number[] {
  if (n <= 0) return [];
  if (n === 1) return [(from + to) / 2];
  return Array.from({ length: n }, (_, i) => from + ((to - from) * i) / (n - 1));
}

/** Height the vertical flow needs for this model; the horizontal flow fills its frame instead. */
export function verticalHeight(model: MeshModel, askRoom: number): number {
  const wsRows = Math.max(1, Math.ceil(model.workspace.length / 2));
  const zoneBottom = 392 + wsRows * 68 + 26;
  const extRows = Math.ceil(model.external.length / 2);
  return zoneBottom + (extRows > 0 ? 34 + askRoom + extRows * 68 - 12 : askRoom) + 20;
}

/**
 * Places the mesh in a W×H frame. Wide frames run left to right (clients, zone with hub and
 * workspace agents, external peers); narrow frames run top to bottom and set their own height.
 */
export function layoutFlow(model: MeshModel, W: number, H: number, askRoom = 0): FlowLayout {
  const vertical = W < VERTICAL_BELOW;
  const rects = new Map<string, Rect>();
  const ends = new Map<string, Pick<Curve, "p0" | "p3" | "o">>();
  const hub = model.hub;
  let zone: FlowLayout["zone"];

  if (!vertical) {
    const cw = Math.round(Math.min(184, Math.max(150, W * 0.16)));
    const clientYs = spread(model.clients.length, 0.18, 0.82);
    model.clients.forEach((c, i) => rects.set(c.id, { x: 28, y: H * clientYs[i]! - 28, w: cw, h: 56 }));

    zone = { x0: Math.round(W * 0.235), x1: Math.round(W * 0.64), y0: 28, y1: H - 28 };
    const hw = 204;
    const hh = 182;
    const hcx = (zone.x0 + zone.x1) / 2;
    const hcy = H * 0.5;
    const h: Rect = { x: hcx - hw / 2, y: hcy - hh / 2, w: hw, h: hh };
    rects.set(hub.id, h);

    // Workspace agents alternate above and below the hub, centred in their row.
    const above = model.workspace.filter((_, i) => i % 2 === 0);
    const below = model.workspace.filter((_, i) => i % 2 === 1);
    const ay = Math.max(zone.y0 + 52, H * 0.12);
    const room = zone.x1 - zone.x0 - 32;
    const place = (row: readonly MeshNode[], y: number, top: boolean) => {
      const aw = Math.min(176, (room - (row.length - 1) * 12) / Math.max(1, row.length));
      const total = row.length * aw + (row.length - 1) * 12;
      row.forEach((n, i) => {
        const r = { x: hcx - total / 2 + i * (aw + 12), y, w: aw, h: 56 };
        rects.set(n.id, r);
        const px = row.length === 1 ? hcx : h.x + 24 + ((hw - 48) * i) / (row.length - 1);
        ends.set(`${hub.id}>${n.id}`, top
          ? { p0: [px, h.y], p3: [r.x + aw / 2, r.y + 56], o: "v" }
          : { p0: [px, h.y + hh], p3: [r.x + aw / 2, r.y], o: "v" });
      });
    };
    place(above, ay, true);
    place(below, H - ay - 56, false);

    // Peer names run long ("Sample External Research"); widen the column when the frame allows.
    const ew = Math.round(Math.max(cw, Math.min(208, W - 28 - zone.x1 - 64)));
    const ex = W - 28 - ew;
    const n = model.external.length;
    const extYs = n === 1 ? [0.62] : n <= 3 ? spread(n, 0.585, 0.85) : spread(n, 0.14, 0.88);
    model.external.forEach((x, i) => rects.set(x.id, { x: ex, y: H * extYs[i]! - 28, w: ew, h: 56 }));

    const ins = spread(model.clients.length, -54, 54);
    model.clients.forEach((c, i) => {
      const r = rects.get(c.id)!;
      ends.set(`${c.id}>${hub.id}`, { p0: [r.x + r.w, r.y + r.h / 2], p3: [h.x, hcy + ins[i]!], o: "h" });
    });
    const outs = n <= 1 ? [14] : spread(n, 14, Math.min(72, 14 + (n - 1) * 44));
    model.external.forEach((x, i) => {
      const r = rects.get(x.id)!;
      ends.set(`${hub.id}>${x.id}`, { p0: [h.x + hw, hcy + outs[i]!], p3: [ex, r.y + 28], o: "h" });
    });
  } else {
    const pad = 16;
    const gap = 8;
    const nc = Math.max(1, model.clients.length);
    const cw = (W - pad * 2 - gap * (nc - 1)) / nc;
    model.clients.forEach((c, i) => rects.set(c.id, { x: pad + i * (cw + gap), y: 20, w: cw, h: 52 }));

    const wsRows = Math.max(1, Math.ceil(model.workspace.length / 2));
    zone = { x0: 8, x1: W - 8, y0: 112, y1: 392 + wsRows * 68 + 26 };
    const hw = Math.min(230, W - 64);
    const hh = 150;
    const hcx = W / 2;
    const h: Rect = { x: hcx - hw / 2, y: 156, w: hw, h: hh };
    rects.set(hub.id, h);

    const aw = (W - pad * 2 - 76) / 2;
    model.workspace.forEach((n, i) => {
      const left = i % 2 === 0;
      const r = { x: left ? pad : W - pad - aw, y: 392 + Math.floor(i / 2) * 68, w: aw, h: 56 };
      rects.set(n.id, r);
      ends.set(`${hub.id}>${n.id}`, { p0: [left ? h.x + 22 : h.x + hw - 22, h.y + hh], p3: [r.x + aw / 2, r.y], o: "v" });
    });

    const ew = (W - pad * 2 - 12) / 2;
    const top = zone.y1 + 34 + askRoom;
    const n = model.external.length;
    const outs = spread(n, -12 * Math.min(n - 1, 3), 12 * Math.min(n - 1, 3));
    model.external.forEach((x, i) => {
      // A peer alone on its row takes the full width, so long names are not cut.
      const w = i === n - 1 && i % 2 === 0 ? W - pad * 2 : ew;
      const r = { x: i % 2 === 0 ? pad : W - pad - ew, y: top + Math.floor(i / 2) * 68, w, h: 56 };
      rects.set(x.id, r);
      ends.set(`${hub.id}>${x.id}`, { p0: [hcx + (outs[i] ?? 0), h.y + hh], p3: [r.x + Math.min(w / 2, ew / 2), r.y], o: "v" });
    });

    const ins = spread(model.clients.length, 0.2, 0.8);
    model.clients.forEach((c, i) => {
      const r = rects.get(c.id)!;
      ends.set(`${c.id}>${hub.id}`, { p0: [r.x + r.w / 2, r.y + r.h], p3: [h.x + hw * ins[i]!, h.y], o: "v" });
    });
    H = verticalHeight(model, askRoom);
  }

  const curves = new Map<string, Curve>();
  for (const edge of model.edges) {
    const base = ends.get(edge.id);
    if (!base) continue;
    const { lut, len } = lengthTable(base);
    let curve: Curve = { ...base, lut, len };
    if (edge.external) {
      const z = zone;
      const t = crossing(base, (p) => (vertical ? p[1] < z.y1 : p[0] < z.x1));
      const [x, y] = bez(base, t);
      curve = { ...curve, gate: { x, y, t, s: lengthAt(curve, t) / len } };
    }
    curves.set(edge.id, curve);
  }
  return { W, H, vertical, zone, rects, curves };
}

// ---------------------------------------------------------------------------------------------
// The held ctx.ask callout
// ---------------------------------------------------------------------------------------------

export interface AskPlacement {
  readonly left: number;
  readonly top: number;
  readonly width: number | null;
  /** The pointer's x inside the callout. */
  readonly ox: number;
  /** The callout hangs below its anchor, pointing up. */
  readonly below: boolean;
}

/** Gap kept between the callout and the trust-zone border. */
export const ASK_ZONE_GAP = 16;

/**
 * Where the callout for a held strand sits. It stays wholly outside the trust zone, clear of its
 * border by `ASK_ZONE_GAP`, and points at the strand just past the gate: above it on wide frames,
 * below the zone on narrow ones.
 */
export function placeAsk(layout: FlowLayout, edgeId: string, box: { readonly w: number; readonly h: number }): AskPlacement | null {
  const curve = layout.curves.get(edgeId);
  if (!curve?.gate) return null;
  const { zone, W } = layout;
  if (layout.vertical) {
    const left = 16;
    const width = W - 32;
    return { left, top: zone.y1 + 18, width, ox: Math.max(14, Math.min(width - 14, curve.gate.x - left)), below: true };
  }
  const left = zone.x1 + ASK_ZONE_GAP;
  const anchorX = left + 24;
  const t = crossing(curve, (p) => p[0] < anchorX);
  const [ax, ay] = bez(curve, t);
  const ox = Math.max(14, Math.min(box.w - 14, ax - left));
  // Sit above the strand, and above the peer card too when the frame is tight enough to overlap it.
  const peer = layout.rects.get(edgeId.slice(edgeId.indexOf(">") + 1));
  const overPeer = peer !== undefined && left + box.w > peer.x;
  const above = Math.min(ay - 18 - box.h, overPeer ? peer.y - 12 - box.h : Infinity);
  if (above >= 12) return { left, top: above, width: null, ox, below: false };
  return { left, top: ay + 18, width: null, ox, below: true };
}
