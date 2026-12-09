"use client";

import { Bot, Braces, Cpu, Globe, Network, Server, SquareTerminal, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { ProtocolEnvelope, ProtocolKind } from "@/lib/contracts";

import {
  GRAPH_HEIGHT,
  GRAPH_WIDTH,
  routeEnvelope,
  type GraphNode,
  type HopSegment,
  type MeshGraph,
} from "./mesh-graph";
import { PROTOCOLS, protocolMeta } from "./protocol-meta";
import { ProtocolBadge, StatusBadge } from "./ui";

export interface HopPulse {
  readonly key: string;
  readonly envelope: ProtocolEnvelope;
}

const SEGMENT_MS = 820;

export function TopologyGraph({
  graph,
  pulses,
  onPulseDone,
  protocolFilter,
  onToggleProtocol,
  onInspectPeer,
  onConnectClient,
  onFocusChat,
}: {
  readonly graph: MeshGraph;
  readonly pulses: readonly HopPulse[];
  readonly onPulseDone: (key: string) => void;
  readonly protocolFilter: ProtocolKind | null;
  readonly onToggleProtocol: (protocol: ProtocolKind) => void;
  readonly onInspectPeer: (slug: string) => void;
  readonly onConnectClient: (protocol: ProtocolKind) => void;
  readonly onFocusChat: () => void;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const pathRefs = useRef(new Map<string, SVGPathElement>());

  const selectedNode = selected ? graph.byId.get(selected) : undefined;
  useEffect(() => {
    if (selected && !graph.byId.has(selected)) setSelected(null);
  }, [graph, selected]);

  const routed = useMemo(
    () =>
      pulses.map((pulse) => ({
        pulse,
        segments: routeEnvelope(graph, pulse.envelope),
      })),
    [graph, pulses],
  );

  // Pulses that cannot be routed (unknown nodes) finish immediately so the queue never stalls.
  useEffect(() => {
    for (const { pulse, segments } of routed) {
      if (segments.length === 0) onPulseDone(pulse.key);
    }
  }, [routed, onPulseDone]);

  const hotEdges = useMemo(() => {
    const map = new Map<string, string>();
    for (const { pulse, segments } of routed) {
      for (const s of segments) map.set(s.edgeId, protocolMeta(pulse.envelope.protocol).color);
    }
    return map;
  }, [routed]);
  const hotNodes = useMemo(() => {
    const set = new Set<string>();
    for (const { segments } of routed) for (const s of segments) set.add(s.arriveAt);
    return set;
  }, [routed]);

  const focus = hovered ?? selected;
  const isEdgeLit = (from: string, to: string) => focus === null || focus === from || focus === to;

  const registerPath = useCallback((id: string, el: SVGPathElement | null) => {
    if (el) pathRefs.current.set(id, el);
    else pathRefs.current.delete(id);
  }, []);

  return (
    <div className="relative h-full min-h-[340px] w-full overflow-hidden mesh-grid">
      {/* Legend doubles as the protocol filter shared with the envelope stream. */}
      <div className="absolute top-3 left-3 z-10 flex flex-wrap items-center gap-1.5">
        {PROTOCOLS.map((p) => {
          const active = protocolFilter === p;
          const dimmed = protocolFilter !== null && !active;
          return (
            <button
              key={p}
              type="button"
              onClick={() => onToggleProtocol(p)}
              aria-pressed={active}
              title={`${active ? "Clear" : "Filter envelopes by"} ${p}`}
              className={`rounded-full transition focus-visible:ring-2 focus-visible:ring-p-a2a/50 focus-visible:outline-none ${
                dimmed ? "opacity-35 hover:opacity-80" : "opacity-100"
              } ${active ? "ring-1 ring-ink/30" : ""}`}
            >
              <ProtocolBadge protocol={p} size="xs" />
            </button>
          );
        })}
      </div>

      <svg
        viewBox={`0 0 ${GRAPH_WIDTH} ${GRAPH_HEIGHT}`}
        className="h-full w-full select-none"
        role="img"
        aria-label="Protocol mesh topology"
        onClick={() => setSelected(null)}
      >
        <defs>
          <filter id="hop-glow" x="-200%" y="-200%" width="500%" height="500%">
            <feGaussianBlur stdDeviation="4" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          <linearGradient id="hub-fill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#18181d" />
            <stop offset="100%" stopColor="#0d0d10" />
          </linearGradient>
        </defs>

        {/* Column captions */}
        {[
          { x: 118, label: "CLIENTS" },
          { x: 500, label: "COORDINATOR" },
          { x: 868, label: "A2A AGENTS & PEERS" },
        ].map((c) => (
          <text
            key={c.label}
            x={c.x}
            y={GRAPH_HEIGHT - 12}
            textAnchor="middle"
            className="fill-faint font-mono text-[10px] tracking-[0.18em]"
          >
            {c.label}
          </text>
        ))}

        {/* Edges */}
        {graph.edges.map((edge) => {
          const meta = protocolMeta(edge.protocol);
          const hot = hotEdges.get(edge.id);
          const lit = isEdgeLit(edge.from, edge.to);
          const filteredOut = protocolFilter !== null && edge.protocol !== protocolFilter;
          const opacity = hot ? 1 : filteredOut ? 0.12 : lit ? (edge.active ? 0.62 : 0.3) : 0.14;
          return (
            <g key={edge.id}>
              <path
                ref={(el) => registerPath(edge.id, el)}
                d={edge.d}
                fill="none"
                stroke={hot ?? meta.color}
                strokeOpacity={opacity}
                strokeWidth={hot ? 2 : 1.25}
                strokeDasharray={edge.active ? undefined : "4 5"}
                className="transition-[stroke-opacity,stroke-width] duration-300"
              />
              {edge.active && lit && !filteredOut ? (
                <path
                  d={edge.d}
                  fill="none"
                  stroke={meta.color}
                  strokeOpacity={0.35}
                  strokeWidth={1.25}
                  strokeDasharray="2 14"
                  className="animate-dash"
                />
              ) : null}
            </g>
          );
        })}

        {/* Edge labels at curve midpoints */}
        {graph.edges.map((edge) => {
          const from = graph.byId.get(edge.from)!;
          const to = graph.byId.get(edge.to)!;
          if (!isEdgeLit(edge.from, edge.to) || focus === null) return null;
          const x = (from.x + to.x) / 2;
          const y = (from.y + to.y) / 2;
          const label = edge.label || edge.protocol;
          return (
            <g key={`label-${edge.id}`} transform={`translate(${x} ${y})`} className="animate-fade-in">
              <rect
                x={-(label.length * 3.4 + 8)}
                y={-9}
                width={label.length * 6.8 + 16}
                height={18}
                rx={9}
                fill="#0b0b0d"
                stroke={protocolMeta(edge.protocol).color}
                strokeOpacity={0.4}
              />
              <text
                textAnchor="middle"
                dy={3.5}
                className="font-mono text-[10px]"
                fill={protocolMeta(edge.protocol).color}
              >
                {label}
              </text>
            </g>
          );
        })}

        {/* Nodes */}
        {graph.nodes.map((node) => (
          <NodeCard
            key={node.id}
            node={node}
            hot={hotNodes.has(node.id)}
            dimmed={focus !== null && focus !== node.id && !isNeighbor(graph, focus, node.id)}
            selected={selected === node.id}
            onHover={setHovered}
            onSelect={(id) => setSelected((cur) => (cur === id ? null : id))}
          />
        ))}

        {/* Hop pulses */}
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
      </svg>

      {selectedNode ? (
        <NodeInspector
          node={selectedNode}
          graph={graph}
          onClose={() => setSelected(null)}
          onInspectPeer={onInspectPeer}
          onConnectClient={onConnectClient}
          onFocusChat={onFocusChat}
        />
      ) : (
        <p className="pointer-events-none absolute top-3.5 right-3 hidden font-mono text-[10.5px] text-faint md:block">
          click a node to inspect · legend filters envelopes
        </p>
      )}
    </div>
  );
}

function isNeighbor(graph: MeshGraph, a: string, b: string): boolean {
  return graph.edges.some((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a));
}

function nodeIcon(node: GraphNode): ReactNode {
  const cls = "size-[14px]";
  if (node.kind === "hub") return <Network className="size-[18px]" />;
  if (node.kind === "client") {
    if (node.protocols.includes("acp")) return <SquareTerminal className={cls} />;
    if (node.protocols.includes("mcp")) return <Braces className={cls} />;
    return <Globe className={cls} />;
  }
  if (node.kind === "workspace-agent") return <Cpu className={cls} />;
  return node.peer?.protocol === "remote-eve" ? <Server className={cls} /> : <Bot className={cls} />;
}

function NodeCard({
  node,
  hot,
  dimmed,
  selected,
  onHover,
  onSelect,
}: {
  readonly node: GraphNode;
  readonly hot: boolean;
  readonly dimmed: boolean;
  readonly selected: boolean;
  readonly onHover: (id: string | null) => void;
  readonly onSelect: (id: string) => void;
}) {
  const isHub = node.kind === "hub";
  const accent =
    node.status === "unreachable"
      ? "var(--color-bad)"
      : protocolMeta(isHub ? "a2a" : (node.protocols[0] ?? "web")).color;
  const x = node.x - node.w / 2;
  const y = node.y - node.h / 2;
  const label = node.label.length > 20 ? `${node.label.slice(0, 19)}…` : node.label;
  const subtitle = node.subtitle.length > 24 ? `${node.subtitle.slice(0, 23)}…` : node.subtitle;

  return (
    <g
      role="button"
      tabIndex={0}
      aria-label={`${node.label} (${node.kind})`}
      aria-pressed={selected}
      className="cursor-pointer outline-none transition-opacity duration-300"
      style={{ opacity: dimmed ? 0.35 : 1 }}
      onMouseEnter={() => onHover(node.id)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(node.id)}
      onBlur={() => onHover(null)}
      onClick={(event) => {
        event.stopPropagation();
        onSelect(node.id);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect(node.id);
        }
      }}
    >
      {hot ? (
        <rect
          x={x}
          y={y}
          width={node.w}
          height={node.h}
          rx={isHub ? 16 : 12}
          fill="none"
          stroke={accent}
          strokeWidth={2}
          className="svg-node animate-pulse-ring"
        />
      ) : null}
      <rect
        x={x}
        y={y}
        width={node.w}
        height={node.h}
        rx={isHub ? 16 : 12}
        fill={isHub ? "url(#hub-fill)" : "#0e0e11"}
        stroke={selected || hot ? accent : "#2c2c33"}
        strokeOpacity={selected || hot ? 0.9 : 1}
        strokeWidth={selected ? 1.5 : 1}
        className="transition-[stroke] duration-300"
      />
      <rect x={x + 10} y={node.y - 1 - (isHub ? 13 : 10)} width={isHub ? 26 : 20} height={isHub ? 26 : 20} rx={6} fill={accent} fillOpacity={0.12} />
      <foreignObject
        x={x + 10}
        y={node.y - 1 - (isHub ? 13 : 10)}
        width={isHub ? 26 : 20}
        height={isHub ? 26 : 20}
        className="pointer-events-none"
      >
        <div className="flex h-full w-full items-center justify-center" style={{ color: accent }}>
          {nodeIcon(node)}
        </div>
      </foreignObject>
      <text
        x={x + (isHub ? 46 : 38)}
        y={node.y - (node.h > 44 ? 3 : 0)}
        className={`fill-ink ${isHub ? "text-[15px] font-semibold" : "text-[12.5px] font-medium"}`}
      >
        {label}
      </text>
      {node.h > 44 ? (
        <text x={x + (isHub ? 46 : 38)} y={node.y + 13} className="fill-muted-foreground font-mono text-[9.5px]">
          {subtitle}
        </text>
      ) : null}
      <circle
        cx={x + node.w - 12}
        cy={y + 12}
        r={3}
        fill={
          node.status === "unreachable"
            ? "var(--color-bad)"
            : node.status === "local-built-in"
              ? "var(--color-p-a2a)"
              : "var(--color-ok)"
        }
      />
    </g>
  );
}

/**
 * One glowing dot traveling an edge. Driven by rAF + getPointAtLength rather than SMIL
 * `<animateMotion>`, whose `begin` is relative to document load and misfires for nodes inserted
 * after the fact.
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
    const total = path.getTotalLength();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const duration = reduced ? 1 : SEGMENT_MS;
    let raf = 0;
    let start: number | undefined;
    g.style.opacity = "0";
    const tick = (now: number) => {
      start ??= now + delayMs;
      const t = Math.min(1, Math.max(0, (now - start) / duration));
      if (now >= start) {
        const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
        const point = path.getPointAtLength((segment.reverse ? 1 - eased : eased) * total);
        g.setAttribute("transform", `translate(${point.x} ${point.y})`);
        g.style.opacity = String(t > 0.92 ? (1 - t) / 0.08 : 1);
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
    <g ref={dot} style={{ opacity: 0 }} filter="url(#hop-glow)" className="pointer-events-none">
      <circle r={7} fill={color} fillOpacity={0.22} />
      <circle r={3.5} fill={color} />
    </g>
  );
}

function NodeInspector({
  node,
  graph,
  onClose,
  onInspectPeer,
  onConnectClient,
  onFocusChat,
}: {
  readonly node: GraphNode;
  readonly graph: MeshGraph;
  readonly onClose: () => void;
  readonly onInspectPeer: (slug: string) => void;
  readonly onConnectClient: (protocol: ProtocolKind) => void;
  readonly onFocusChat: () => void;
}) {
  const links = graph.edges.filter((e) => e.from === node.id || e.to === node.id);
  return (
    <div className="absolute right-3 bottom-3 z-10 w-[min(320px,calc(100%-24px))] animate-fade-in rounded-xl border border-line-strong bg-raised/95 p-3 shadow-2xl backdrop-blur">
      <div className="flex items-start gap-2">
        <div className="min-w-0">
          <p className="truncate text-[13px] font-medium text-ink">{node.label}</p>
          <p className="font-mono text-[10.5px] text-faint">
            {node.kind} · {node.id}
          </p>
        </div>
        <div className="ml-auto flex items-center gap-1.5">
          <StatusBadge status={node.status} />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close inspector"
            className="rounded-md p-1 text-faint transition hover:bg-line hover:text-ink"
          >
            <X className="size-3.5" />
          </button>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-1">
        {node.protocols.map((p) => (
          <ProtocolBadge key={p} protocol={p} size="xs" />
        ))}
      </div>
      <p className="mt-2 text-[11.5px] text-muted-foreground">
        {links.length} link{links.length === 1 ? "" : "s"}:{" "}
        {links
          .map((e) => (e.from === node.id ? `→ ${graph.byId.get(e.to)?.label}` : `← ${graph.byId.get(e.from)?.label}`))
          .join(", ")}
      </p>
      {node.peer ? (
        <p className="mt-1 truncate font-mono text-[10.5px] text-faint" title={node.peer.rpcUrl}>
          {node.peer.rpcUrl}
        </p>
      ) : null}
      <div className="mt-3 flex gap-1.5">
        {node.kind === "client" ? (
          <InspectorAction onClick={() => onConnectClient(node.protocols[0] ?? "web")}>
            {node.protocols.includes("web") ? "Open hub chat" : "Show connect snippet"}
          </InspectorAction>
        ) : null}
        {node.kind === "hub" ? (
          <>
            <InspectorAction onClick={onFocusChat}>Message hub</InspectorAction>
            <InspectorAction onClick={() => onConnectClient("a2a")}>Hub agent card</InspectorAction>
          </>
        ) : null}
        {node.kind === "workspace-agent" || node.kind === "external-a2a" ? (
          <InspectorAction onClick={() => onInspectPeer(node.id)}>
            {node.peer ? "Inspect agent card" : "Register as peer"}
          </InspectorAction>
        ) : null}
      </div>
    </div>
  );
}

function InspectorAction({ children, onClick }: { readonly children: ReactNode; readonly onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-md border border-line-strong bg-surface px-2.5 py-1 text-[11.5px] text-ink transition hover:border-faint focus-visible:ring-2 focus-visible:ring-p-a2a/50 focus-visible:outline-none"
    >
      {children}
    </button>
  );
}
