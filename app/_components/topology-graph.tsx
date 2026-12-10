"use client";

import { MessageSquare, Play, Search, ShieldAlert, SquareTerminal, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, type KeyboardEvent, type ReactNode } from "react";

import { BRIDGE_ROUTES, type ProtocolEnvelope, type ProtocolKind } from "@/lib/contracts";
import { cn } from "@/lib/utils";

import type { ConnectTab } from "./connect-drawer";
import {
  envelopesOnEdge,
  LEGEND_ORIGIN,
  nodeLanes,
  routeEnvelope,
  TRUST_ZONE,
  type GraphEdge,
  type GraphNode,
  type HopSegment,
  type MeshGraph,
} from "./mesh-graph";
import { protocolMeta, shortEnvelopeId } from "./protocol-meta";
import { ProtocolBadge, studioButton, studioButtonSm } from "./ui";

export interface HopPulse {
  readonly key: string;
  readonly envelope: ProtocolEnvelope;
}

export type SchematicSelection = { readonly kind: "node" | "edge"; readonly id: string } | null;

/** What the ctx.ask gate on a cross-boundary trace currently shows. */
export type GateState = "idle" | "held" | "fwd" | "denied";

const GATE_LABEL: Record<GateState, string> = {
  idle: "ctx.ask gate",
  held: "ctx.ask held",
  fwd: "ctx.ask approved",
  denied: "ctx.ask denied",
};

const SEGMENT_MS = 900;

const LEGEND: readonly { protocol: ProtocolKind; label: string }[] = [
  { protocol: "a2a", label: "A2A" },
  { protocol: "mcp", label: "MCP" },
  { protocol: "acp", label: "ACP stdio" },
  { protocol: "remote-eve", label: "Remote-Eve" },
  { protocol: "web", label: "Web" },
];

function activate(event: KeyboardEvent, run: () => void) {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    event.stopPropagation();
    run();
  }
}

export function TopologyGraph({
  graph,
  pulses,
  onPulseDone,
  protocolFilter,
  selection,
  onSelect,
  gateState,
  onGate,
}: {
  readonly graph: MeshGraph;
  readonly pulses: readonly HopPulse[];
  readonly onPulseDone: (key: string) => void;
  readonly protocolFilter: ProtocolKind | null;
  readonly selection: SchematicSelection;
  readonly onSelect: (selection: SchematicSelection) => void;
  readonly gateState: GateState;
  readonly onGate: () => void;
}) {
  const pathRefs = useRef(new Map<string, SVGPathElement>());

  const routed = useMemo(
    () => pulses.map((pulse) => ({ pulse, segments: routeEnvelope(graph, pulse.envelope) })),
    [graph, pulses],
  );

  // Pulses that cannot be routed (unknown nodes) finish immediately so the queue never stalls.
  useEffect(() => {
    for (const { pulse, segments } of routed) if (segments.length === 0) onPulseDone(pulse.key);
  }, [routed, onPulseDone]);

  const hotEdges = useMemo(() => new Set(routed.flatMap(({ segments }) => segments.map((s) => s.edgeId))), [routed]);
  const hotNodes = useMemo(() => new Set(routed.flatMap(({ segments }) => segments.map((s) => s.arriveAt))), [routed]);

  const registerPath = useCallback((id: string, el: SVGPathElement | null) => {
    if (el) pathRefs.current.set(id, el);
    else pathRefs.current.delete(id);
  }, []);

  const toggle = (kind: "node" | "edge", id: string) =>
    onSelect(selection?.kind === kind && selection.id === id ? null : { kind, id });

  const zoneHeight = graph.height - TRUST_ZONE.y - 10;

  return (
    <div className="scroll-quiet overflow-x-auto rounded-t-lg border-b border-line bg-deck">
      <svg
        viewBox={`0 0 ${graph.width} ${graph.height}`}
        className="schem block h-auto w-full min-w-[600px] select-none"
        role="group"
        aria-label="Protocol schematic. Select a node or trace to inspect it."
        onClick={() => onSelect(null)}
      >
        <rect
          className="encl"
          x={TRUST_ZONE.x}
          y={TRUST_ZONE.y}
          width={TRUST_ZONE.right - TRUST_ZONE.x}
          height={zoneHeight}
          rx={4}
        />
        <text className="zone" x={TRUST_ZONE.x + 12} y={TRUST_ZONE.y + 19}>
          Workspace trust zone
        </text>

        <g className="legend" transform={`translate(${LEGEND_ORIGIN.x} ${LEGEND_ORIGIN.y})`} aria-hidden>
          {LEGEND.map((l, i) => (
            <g key={l.protocol}>
              <path d={`M0 ${i * 18}h26`} className={`trace l-${l.protocol}`} />
              <text x={34} y={i * 18 + 4}>
                {l.label}
              </text>
            </g>
          ))}
        </g>

        <g>
          {graph.edges.map((edge) => (
            <EdgeTrace
              key={edge.id}
              edge={edge}
              graph={graph}
              hot={hotEdges.has(edge.id)}
              selected={selection?.kind === "edge" && selection.id === edge.id}
              dimmed={protocolFilter !== null && edge.protocol !== protocolFilter}
              registerPath={registerPath}
              onSelect={() => toggle("edge", edge.id)}
            />
          ))}
        </g>

        <g>
          {graph.nodes.map((node) => (
            <NodeBox
              key={node.id}
              node={node}
              hot={hotNodes.has(node.id)}
              selected={selection?.kind === "node" && selection.id === node.id}
              dimmed={protocolFilter !== null && !nodeLanes(graph, node).has(protocolFilter)}
              onSelect={() => toggle("node", node.id)}
            />
          ))}
        </g>

        {graph.edges
          .filter((e) => e.gate)
          .map((edge) => (
            <Gate
              key={`gate:${edge.id}`}
              x={edge.gate!.x}
              y={edge.gate!.y}
              state={gateState}
              peer={graph.byId.get(edge.to)?.label ?? edge.to}
              dimmed={protocolFilter !== null && edge.protocol !== protocolFilter}
              onActivate={onGate}
            />
          ))}

        <g aria-hidden className="pointer-events-none">
          {routed.map(({ pulse, segments }) =>
            segments.map((segment, i) => (
              <HopDot
                key={`${pulse.key}:${i}`}
                segment={segment}
                color={protocolMeta(pulse.envelope.protocol).color}
                delayMs={i * SEGMENT_MS}
                pathRefs={pathRefs}
                onDone={i === segments.length - 1 ? () => onPulseDone(pulse.key) : undefined}
              />
            )),
          )}
        </g>
      </svg>
    </div>
  );
}

function EdgeTrace({
  edge,
  graph,
  hot,
  selected,
  dimmed,
  registerPath,
  onSelect,
}: {
  readonly edge: GraphEdge;
  readonly graph: MeshGraph;
  readonly hot: boolean;
  readonly selected: boolean;
  readonly dimmed: boolean;
  readonly registerPath: (id: string, el: SVGPathElement | null) => void;
  readonly onSelect: () => void;
}) {
  const from = graph.byId.get(edge.from)?.name ?? edge.from;
  const to = graph.byId.get(edge.to)?.name ?? edge.to;
  return (
    <g
      className={cn("edge", hot && "hot", selected && "sel", dimmed && "dim")}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={`${from} to ${to}, ${protocolMeta(edge.protocol).label} trace at ${edge.pin.text}`}
      onClick={(event) => {
        event.stopPropagation();
        onSelect();
      }}
      onKeyDown={(event) => activate(event, onSelect)}
    >
      <path
        ref={(el) => registerPath(edge.id, el)}
        className={`trace l-${edge.protocol}`}
        d={edge.d}
        style={edge.active ? undefined : { opacity: 0.45 }}
      />
      <path className="hit" d={edge.d} />
      <text className="pin" x={edge.pin.x} y={edge.pin.y}>
        {edge.pin.text}
      </text>
    </g>
  );
}

function statusFill(node: GraphNode): string {
  if (node.status === "unreachable") return "var(--deny)";
  if (node.external) return "var(--warn)";
  return "var(--ok)";
}

function NodeBox({
  node,
  hot,
  selected,
  dimmed,
  onSelect,
}: {
  readonly node: GraphNode;
  readonly hot: boolean;
  readonly selected: boolean;
  readonly dimmed: boolean;
  readonly onSelect: () => void;
}) {
  const isHub = node.kind === "hub";
  const tall = node.h > 44;
  return (
    <g
      className={cn("node", node.external && "ext", selected && "sel", hot && "hot", dimmed && "dim")}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={`${node.label}, ${node.role}${node.status === "unreachable" ? ", unreachable" : ""}`}
      onClick={(event) => {
        event.stopPropagation();
        onSelect();
      }}
      onKeyDown={(event) => activate(event, onSelect)}
    >
      <rect className="frame" x={node.x} y={node.y} width={node.w} height={node.h} rx={5} />
      {isHub ? (
        <>
          {node.ports.map((port, i) => (
            <g key={`${port.side}:${i}`}>
              <path
                className="tick"
                d={port.side === "left" ? `M${node.x} ${port.y} h7` : `M${node.x + node.w} ${port.y} h-7`}
              />
              <text
                className="port"
                x={port.side === "left" ? node.x + 11 : node.x + node.w - 11}
                y={port.y + 4}
                textAnchor={port.side === "left" ? "start" : "end"}
              >
                {port.label}
              </text>
            </g>
          ))}
          <text className="nm" x={node.cx} y={node.y + 22} textAnchor="middle">
            hub
          </text>
          <text className="rl" x={node.cx} y={node.y + node.h - 12} textAnchor="middle">
            coordinator
          </text>
        </>
      ) : (
        <>
          <text className="nm" x={node.x + 10} y={node.y + (tall ? 22 : 18)} style={node.external ? { fontSize: 12 } : undefined}>
            {node.name}
          </text>
          <text className="rl" x={node.x + 10} y={node.y + (tall ? 39 : 33)}>
            {node.role}
          </text>
          {node.host ? (
            <text x={node.x} y={node.y + node.h + 15}>
              {node.host}
            </text>
          ) : null}
        </>
      )}
      <circle className="st" cx={node.x + node.w - 9} cy={node.y + 9} r={3.5} style={{ fill: statusFill(node) }} />
    </g>
  );
}

function Gate({
  x,
  y,
  state,
  peer,
  dimmed,
  onActivate,
}: {
  readonly x: number;
  readonly y: number;
  readonly state: GateState;
  readonly peer: string;
  readonly dimmed: boolean;
  readonly onActivate: () => void;
}) {
  return (
    <g
      className={cn("gate", dimmed && "dim")}
      data-state={state}
      transform={`translate(${x} ${y})`}
      role="button"
      tabIndex={0}
      aria-label={`${GATE_LABEL[state]} for ${peer}. Review the approval.`}
      onClick={(event) => {
        event.stopPropagation();
        onActivate();
      }}
      onKeyDown={(event) => activate(event, onActivate)}
    >
      <rect className="ring" x={-10} y={-10} width={20} height={20} transform="rotate(45)" />
      <rect className="d" x={-10} y={-10} width={20} height={20} transform="rotate(45)" />
      {state === "held" ? (
        <path d="M-3 -4.5v9M3 -4.5v9" stroke="var(--warn)" strokeWidth={2} strokeLinecap="round" />
      ) : state === "fwd" ? (
        <path
          d="M-4.5 .5l3 3L4.8 -3.5"
          fill="none"
          stroke="var(--ok)"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : state === "denied" ? (
        <path d="M-3.8 -3.8l7.6 7.6M3.8 -3.8l-7.6 7.6" stroke="var(--deny)" strokeWidth={2} strokeLinecap="round" />
      ) : (
        <circle r={2.5} fill="var(--ink-3)" />
      )}
      <text className="glbl" x={-14} y={-18} textAnchor="end">
        {GATE_LABEL[state]}
      </text>
    </g>
  );
}

/**
 * One dot traveling a trace. Driven by rAF + getPointAtLength rather than SMIL `<animateMotion>`,
 * whose `begin` is relative to document load and misfires for nodes inserted after the fact.
 * Under reduced motion the trace still lights up (via `.hot`), but the dot does not travel.
 */
function HopDot({
  segment,
  color,
  delayMs,
  pathRefs,
  onDone,
}: {
  readonly segment: HopSegment;
  readonly color: string;
  readonly delayMs: number;
  readonly pathRefs: React.RefObject<Map<string, SVGPathElement>>;
  readonly onDone?: () => void;
}) {
  const dot = useRef<SVGGElement>(null);
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });

  useEffect(() => {
    const path = pathRefs.current?.get(segment.edgeId);
    const g = dot.current;
    if (!path || !g) {
      done.current?.();
      return;
    }
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      const t = setTimeout(() => done.current?.(), delayMs + 700);
      return () => clearTimeout(t);
    }
    const total = path.getTotalLength();
    let raf = 0;
    let start: number | undefined;
    g.style.opacity = "0";
    const tick = (now: number) => {
      start ??= now + delayMs;
      const t = Math.min(1, Math.max(0, (now - start) / SEGMENT_MS));
      if (now >= start) {
        const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
        const point = path.getPointAtLength((segment.reverse ? 1 - eased : eased) * total);
        g.setAttribute("transform", `translate(${point.x} ${point.y})`);
        g.style.opacity = String(t > 0.9 ? (1 - t) / 0.1 : 1);
      }
      if (t < 1) raf = requestAnimationFrame(tick);
      else done.current?.();
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // Primitive deps: polling rebuilds the graph (and segment objects) every few seconds, and an
    // in-flight hop must not restart when that happens.
  }, [segment.edgeId, segment.reverse, delayMs, pathRefs]);

  return (
    <g ref={dot} style={{ opacity: 0 }}>
      <circle r={8} fill={color} fillOpacity={0.22} />
      <circle r={4} fill={color} />
    </g>
  );
}

/* ---------- selection strip ---------- */

const CLIENT_COPY: Record<ProtocolKind, { desc: string; tab?: ConnectTab; action: string }> = {
  acp: {
    desc: "Editor session. Zed launches eve acp as a stdio subprocess and bridges ACP onto the hub.",
    tab: "acp",
    action: "Show ACP snippet",
  },
  mcp: {
    desc: "Claude Code, Cursor or any Streamable HTTP MCP client calling hub tools.",
    tab: "mcp",
    action: "Show MCP snippet",
  },
  web: { desc: "People chatting with the hub in this studio.", action: "Message hub" },
  a2a: { desc: "An A2A client calling the hub's JSON-RPC endpoint.", tab: "a2a", action: "Show Agent Card" },
  "remote-eve": { desc: "A remote eve session delegating to the hub.", tab: "a2a", action: "Show Agent Card" },
};

function Endpoints({ items }: { readonly items: readonly (readonly [string, string])[] }) {
  return (
    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[12px] [overflow-wrap:anywhere] text-ink-2">
      {items.map(([k, v]) => (
        <span key={`${k}:${v}`}>
          <b className="font-semibold text-ink">{k}</b> {v}
        </span>
      ))}
    </div>
  );
}

function StripButton({
  children,
  onClick,
  ghost,
}: {
  readonly children: ReactNode;
  readonly onClick: () => void;
  readonly ghost?: boolean;
}) {
  return (
    <button type="button" onClick={onClick} className={cn(studioButton, studioButtonSm, ghost && "bg-transparent")}>
      {children}
    </button>
  );
}

export function SelectionStrip({
  graph,
  selection,
  envelopes,
  origin,
  gateState,
  onClear,
  onConnect,
  onFocusChat,
  onInspectPeer,
  onInspectEnvelope,
  onReplayEdge,
  onReviewApproval,
}: {
  readonly graph: MeshGraph;
  readonly selection: SchematicSelection;
  readonly envelopes: readonly ProtocolEnvelope[];
  readonly origin: string;
  readonly gateState: GateState;
  readonly onClear: () => void;
  readonly onConnect: (tab: ConnectTab) => void;
  readonly onFocusChat: () => void;
  readonly onInspectPeer: (slug: string) => void;
  readonly onInspectEnvelope: (envelopeId: string) => void;
  readonly onReplayEdge: (edgeId: string) => void;
  readonly onReviewApproval: () => void;
}) {
  const clear = (
    <StripButton ghost onClick={onClear}>
      <X /> Clear selection
    </StripButton>
  );

  let body: ReactNode;
  const node = selection?.kind === "node" ? graph.byId.get(selection.id) : undefined;
  const edge = selection?.kind === "edge" ? graph.edges.find((e) => e.id === selection.id) : undefined;

  if (node) {
    let desc: string;
    let eps: (readonly [string, string])[];
    const actions: ReactNode[] = [];
    if (node.kind === "client") {
      const lane = node.protocols[0] ?? "web";
      const copy = CLIENT_COPY[lane];
      desc = copy.desc;
      eps = [
        [protocolMeta(lane).label, lane === "acp" ? `eve acp --url ${origin}/eve/hub` : lane === "mcp" ? BRIDGE_ROUTES.hubMcp : "/eve/hub/v1"],
      ];
      actions.push(
        <StripButton key="go" onClick={() => (copy.tab ? onConnect(copy.tab) : onFocusChat())}>
          {copy.tab ? <SquareTerminal /> : <MessageSquare />} {copy.action}
        </StripButton>,
      );
    } else if (node.kind === "hub") {
      desc = "Coordinator agent. Takes Web, MCP and ACP ingress and fans work out to peers over A2A.";
      eps = [
        ["Web", "/eve/hub/v1"],
        ["MCP", BRIDGE_ROUTES.hubMcp],
        ["A2A", BRIDGE_ROUTES.hubA2A],
        ["Card", "/.well-known/agent-card.json"],
      ];
      actions.push(
        <StripButton key="chat" onClick={onFocusChat}>
          <MessageSquare /> Message hub
        </StripButton>,
        <StripButton key="card" onClick={() => onConnect("a2a")}>
          Show hub Agent Card
        </StripButton>,
      );
    } else {
      desc = node.external
        ? "External A2A peer outside the trust zone. Every hop to it passes the ctx.ask gate first."
        : "Workspace agent inside the trust zone. The hub calls it over A2A with your principal forwarded.";
      if (node.peer?.card.description) desc = `${desc} ${node.peer.card.description}`;
      eps = node.peer
        ? [
            ["A2A", node.peer.rpcUrl],
            ["Tool", node.peer.generatedToolName],
          ]
        : [["A2A", `/eve/${node.id}/v1/a2a`]];
      if (node.external) {
        actions.push(
          <StripButton key="appr" onClick={onReviewApproval}>
            <ShieldAlert /> Review approval
          </StripButton>,
        );
      }
      actions.push(
        <StripButton key="peer" onClick={() => onInspectPeer(node.id)}>
          <Search /> {node.peer ? "Inspect Agent Card" : "Register as peer"}
        </StripButton>,
      );
    }
    body = (
      <>
        <div className="min-w-0 flex-[1_1_280px]">
          <strong className="font-semibold">{node.label}</strong>{" "}
          <span className="font-mono text-[12px] text-ink-3">{node.role}</span>
          <p className="mt-0.5 max-w-[70ch] text-[13px] text-ink-2">{desc}</p>
          <Endpoints items={eps} />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {actions}
          {clear}
        </div>
      </>
    );
  } else if (edge) {
    const list = envelopesOnEdge(graph, edge.id, envelopes);
    const latest = list[0];
    const from = graph.byId.get(edge.from)?.label ?? edge.from;
    const to = graph.byId.get(edge.to)?.label ?? edge.to;
    body = (
      <>
        <div className="min-w-0 flex-[1_1_280px]">
          <span className="inline-flex flex-wrap items-center gap-2">
            <strong className="font-semibold">
              {from} to {to}
            </strong>
            <ProtocolBadge protocol={edge.protocol} />
          </span>
          <p className="mt-0.5 max-w-[70ch] text-[13px] text-ink-2">
            {list.length} {list.length === 1 ? "envelope" : "envelopes"} on this trace.
            {edge.gate ? ` Hops leave the trust zone through the ${gateState === "held" ? "held " : ""}ctx.ask gate.` : ""}
          </p>
          <Endpoints items={[["Pinout", edge.pin.text]]} />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {latest ? (
            <StripButton onClick={() => onInspectEnvelope(latest.envelopeId)}>
              <Search /> Inspect {shortEnvelopeId(latest.envelopeId)}
            </StripButton>
          ) : null}
          <StripButton onClick={() => onReplayEdge(edge.id)}>
            <Play /> Replay hop
          </StripButton>
          {clear}
        </div>
      </>
    );
  } else {
    body = (
      <p className="text-[13px] text-ink-2">Select a node or trace in the schematic to see its endpoints and actions.</p>
    );
  }

  return (
    <div className="flex flex-wrap items-start gap-x-3.5 gap-y-2 px-3 py-2.5" aria-live="polite">
      {body}
    </div>
  );
}
