"use client";

import { useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";

import type { ProtocolEnvelope } from "@/lib/contracts";
import { cn } from "@/lib/utils";

import {
  bez,
  layoutFlow,
  pathD,
  placeAsk,
  pointAtS,
  routeEnvelope,
  VERTICAL_BELOW,
  type Curve,
  type EdgeTraffic,
  type FlowLayout,
  type MeshEdge,
  type MeshModel,
  type MeshNode,
} from "./mesh-graph";
import { protocolMeta } from "./protocol-meta";

/** The one hop parked at the boundary, as the callout shows it. */
export type AskView =
  | {
      /** A ctx.ask this page can answer. */
      readonly kind: "live";
      readonly edgeId: string;
      readonly peer: MeshNode;
      readonly title: string;
      readonly why: string | null;
      readonly message: string | null;
      readonly verdict: { readonly verdict: string; readonly risk: number | null } | null;
      readonly heldSince: number | null;
      readonly sent: boolean;
      readonly sending: "approve" | "deny" | null;
      readonly error: string | null;
    }
  | {
      /** A held envelope whose ctx.ask lives in another session (or is a sample). */
      readonly kind: "parked";
      readonly edgeId: string;
      readonly peer: MeshNode;
      readonly sample: boolean;
    }
  | {
      readonly kind: "settled";
      readonly edgeId: string;
      readonly peer: MeshNode;
      readonly approved: boolean;
      readonly at: number;
    };

export type Scope = { readonly kind: "node" | "edge"; readonly id: string } | null;

export interface MeshFlowHandle {
  /** Sends an envelope's mark along the strands it crossed. */
  readonly play: (envelope: ProtocolEnvelope) => void;
}

interface Mark {
  edgeId: string;
  s: number;
  s0: number;
  s1: number;
  start: number;
  /** Parks at the gate instead of fading at the far end. */
  park: boolean;
  parked: boolean;
  arrived: boolean;
  node: SVGGElement;
  onArrive?: () => void;
}

const SVGNS = "http://www.w3.org/2000/svg";

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function seeded(seed: number) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

function fmtParked(since: number, now: number): string {
  const s = Math.max(0, Math.round((now - since) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

function clock(ms: number): string {
  return new Date(ms).toTimeString().slice(0, 8);
}

export function MeshFlow({
  ref,
  model,
  traffic,
  heldEdges,
  lit,
  scope,
  ask,
  onScope,
  onAnswer,
  onReadMessage,
  onRunGoverned,
}: {
  readonly ref?: Ref<MeshFlowHandle>;
  readonly model: MeshModel;
  readonly traffic: ReadonlyMap<string, EdgeTraffic>;
  readonly heldEdges: ReadonlySet<string>;
  /** Strands in focus; null when nothing narrows the view. */
  readonly lit: ReadonlySet<string> | null;
  readonly scope: Scope;
  readonly ask: AskView | null;
  readonly onScope: (scope: Scope) => void;
  readonly onAnswer: (kind: "approve" | "deny") => void;
  readonly onReadMessage: () => void;
  readonly onRunGoverned: () => void;
}) {
  const uid = useId().replace(/:/g, "");
  const host = useRef<HTMLElement>(null);
  const [frame, setFrame] = useState<{ W: number; H: number } | null>(null);
  const [box, setBox] = useState({ w: 328, h: 230 });
  const [drawn, setDrawn] = useState(false);

  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const measure = () => setFrame({ W: el.clientWidth, H: el.clientHeight });
    measure();
    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
  }, []);

  useEffect(() => {
    if (!frame || drawn) return;
    if (prefersReducedMotion()) {
      setDrawn(true);
      return;
    }
    let inner = 0;
    const outer = requestAnimationFrame(() => (inner = requestAnimationFrame(() => setDrawn(true))));
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, [frame, drawn]);

  const vertical = frame !== null && frame.W < VERTICAL_BELOW;
  const askRoom = vertical && ask ? box.h + 36 : 0;
  const layout = useMemo(
    () => (frame ? layoutFlow(model, frame.W, frame.H, askRoom) : null),
    [model, frame, askRoom],
  );

  // ---------- envelope marks: imperative, so a travelling mark never re-renders the page ----------
  const marksHost = useRef<SVGGElement>(null);
  const nodesHost = useRef<HTMLDivElement>(null);
  const marks = useRef<Mark[]>([]);
  const layoutRef = useRef<FlowLayout | null>(layout);
  const modelRef = useRef(model);
  const raf = useRef(0);

  const placeMarks = useCallback(() => {
    const l = layoutRef.current;
    if (!l) return;
    for (const m of marks.current) {
      const c = l.curves.get(m.edgeId);
      if (!c) continue;
      const [x, y] = pointAtS(c, m.s);
      m.node.setAttribute("transform", `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
    }
  }, []);

  useLayoutEffect(() => {
    layoutRef.current = layout;
    modelRef.current = model;
    // The marks layer is re-created when the svg first mounts; re-attach and re-place.
    const g = marksHost.current;
    if (g) for (const m of marks.current) if (m.node.parentNode !== g) g.appendChild(m.node);
    placeMarks();
  });

  const removeMark = useCallback((m: Mark) => {
    marks.current = marks.current.filter((x) => x !== m);
    m.node.remove();
  }, []);

  const pulse = useCallback((nodeId: string) => {
    if (prefersReducedMotion()) return;
    const el = nodesHost.current?.querySelector<HTMLElement>(`[data-node="${CSS.escape(nodeId)}"]`);
    const spring = getComputedStyle(document.documentElement).getPropertyValue("--spring").trim() || "ease-out";
    el?.animate([{ transform: "scale(1)" }, { transform: "scale(1.025)" }, { transform: "scale(1)" }], { duration: 520, easing: spring });
  }, []);

  const tick = useCallback(
    (now: number) => {
      raf.current = 0;
      let moving = false;
      for (const m of [...marks.current]) {
        if (m.parked) continue;
        const tau = (now - m.start) / 1000;
        const w = 4.4;
        // Critically damped: the mark settles into the node without overshooting it.
        const p = 1 - (1 + w * tau) * Math.exp(-w * tau);
        m.s = m.s0 + (m.s1 - m.s0) * p;
        if (!m.arrived && p > 0.965) {
          m.arrived = true;
          m.onArrive?.();
        }
        if (p > 0.996) {
          m.s = m.s1;
          m.parked = true;
          if (!m.park) {
            m.node.style.opacity = "0";
            setTimeout(() => removeMark(m), 260);
          }
        } else moving = true;
      }
      placeMarks();
      if (moving) raf.current = requestAnimationFrame(tick);
    },
    [placeMarks, removeMark],
  );

  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const makeMark = useCallback((held: boolean) => {
    const g = document.createElementNS(SVGNS, "g");
    g.setAttribute("class", `mark${held ? " held" : ""}`);
    const rect = document.createElementNS(SVGNS, "rect");
    for (const [k, v] of Object.entries({ x: "-5.5", y: "-3.75", width: "11", height: "7.5", rx: "1.3" })) rect.setAttribute(k, v);
    const flap = document.createElementNS(SVGNS, "path");
    flap.setAttribute("d", "M-5.2 -3.4 L0 0.7 L5.2 -3.4");
    g.append(rect, flap);
    return g;
  }, []);

  const travel = useCallback(
    (edgeId: string, opts: { s0?: number; s1?: number; park?: boolean; held?: boolean; onArrive?: () => void }) => {
      const { s0 = 0, s1 = 1, park = false, held = false, onArrive } = opts;
      const reduced = prefersReducedMotion();
      if (reduced && !park) {
        onArrive?.();
        return;
      }
      const m: Mark = {
        edgeId,
        s: reduced ? s1 : s0,
        s0,
        s1,
        start: performance.now(),
        park,
        parked: reduced,
        arrived: reduced,
        node: makeMark(held),
        onArrive,
      };
      marks.current.push(m);
      marksHost.current?.appendChild(m.node);
      placeMarks();
      if (reduced) onArrive?.();
      else if (!raf.current) raf.current = requestAnimationFrame(tick);
    },
    [makeMark, placeMarks, tick],
  );

  const resume = useCallback(
    (m: Mark, s1: number, onArrive?: () => void) => {
      if (prefersReducedMotion()) {
        removeMark(m);
        onArrive?.();
        return;
      }
      Object.assign(m, { park: false, parked: false, arrived: false, s0: m.s, s1, start: performance.now(), onArrive });
      if (!raf.current) raf.current = requestAnimationFrame(tick);
    },
    [removeMark, tick],
  );

  useImperativeHandle(
    ref,
    () => ({
      play(envelope) {
        const l = layoutRef.current;
        if (!l || envelope.status === "error") return;
        const segments = routeEnvelope(modelRef.current, envelope);
        if (envelope.status === "awaiting_approval") {
          const last = segments.at(-1);
          const gate = last ? l.curves.get(last.edgeId)?.gate : undefined;
          if (!last || !gate) return;
          // Replace the static parked mark with one that travels in and parks.
          for (const m of marks.current.filter((x) => x.edgeId === last.edgeId && x.park)) removeMark(m);
          travel(last.edgeId, { s1: gate.s, park: true, held: true });
          return;
        }
        const step = (i: number) => {
          const seg = segments[i];
          if (!seg) return;
          travel(seg.edgeId, {
            s0: seg.reverse ? 1 : 0,
            s1: seg.reverse ? 0 : 1,
            onArrive: () => {
              pulse(seg.arriveAt);
              setTimeout(() => step(i + 1), 120);
            },
          });
        };
        step(0);
      },
    }),
    [pulse, removeMark, travel],
  );

  // Park a mark at every held gate; release it when the hold settles.
  const settledRef = useRef(ask?.kind === "settled" ? ask : null);
  settledRef.current = ask?.kind === "settled" ? ask : settledRef.current;
  useEffect(() => {
    if (!layout) return;
    for (const edgeId of heldEdges) {
      const gate = layout.curves.get(edgeId)?.gate;
      if (!gate) continue;
      const existing = marks.current.find((m) => m.edgeId === edgeId && m.park);
      if (existing) {
        // A resize moves the gate along a new curve; keep a resting mark on it.
        if (existing.parked) existing.s = existing.s0 = existing.s1 = gate.s;
        continue;
      }
      const m: Mark = {
        edgeId,
        s: gate.s,
        s0: gate.s,
        s1: gate.s,
        start: 0,
        park: true,
        parked: true,
        arrived: true,
        node: makeMark(true),
      };
      marks.current.push(m);
      marksHost.current?.appendChild(m.node);
    }
    for (const m of marks.current.filter((x) => x.park && !heldEdges.has(x.edgeId))) {
      const settled = settledRef.current;
      const edge = modelRef.current.edges.find((e) => e.id === m.edgeId);
      if (settled && settled.edgeId === m.edgeId && settled.approved) resume(m, 1, () => edge && pulse(edge.to));
      else resume(m, 0, () => edge && pulse(edge.from));
    }
    placeMarks();
  }, [heldEdges, layout, makeMark, placeMarks, pulse, resume]);

  // ---------- the callout ----------
  const askEl = useRef<HTMLDivElement>(null);
  const [askState, setAskState] = useState<"enter" | "" | "leave">("enter");
  const askKey = ask ? `${ask.kind}:${ask.edgeId}` : "";
  useLayoutEffect(() => {
    const el = askEl.current;
    if (!el) return;
    const measure = () => {
      const next = { w: el.offsetWidth, h: el.offsetHeight };
      setBox((cur) => (cur.w === next.w && cur.h === next.h ? cur : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [askKey, layout?.W]);
  useEffect(() => {
    if (!askKey) return;
    if (prefersReducedMotion()) {
      setAskState("");
      return;
    }
    setAskState("enter");
    let inner = 0;
    const outer = requestAnimationFrame(() => (inner = requestAnimationFrame(() => setAskState(""))));
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, [askKey]);

  const [now, setNow] = useState(() => Date.now());
  const ticking = ask?.kind === "live" && ask.heldSince !== null;
  useEffect(() => {
    if (!ticking) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ticking]);

  const placement = layout && ask ? placeAsk(layout, ask.edgeId, box) : null;
  const askDim = ask?.kind === "live" && lit !== null && !lit.has(ask.edgeId);

  // ---------- render ----------
  const anyFocus = lit !== null;
  const heldCount = heldEdges.size;
  const downCount = model.external.filter((n) => n.status === "unreachable").length;

  return (
    <section
      ref={host}
      className="mesh"
      aria-label="Protocol mesh. Select an agent or a strand to scope the envelopes."
      style={vertical && layout ? { height: layout.H } : undefined}
    >
      {layout ? (
        <>
          <svg viewBox={`0 0 ${layout.W} ${layout.H}`} role="group" aria-label="Strands between clients, the hub and its peers">
            <Strands
              uid={uid}
              layout={layout}
              model={model}
              traffic={traffic}
              heldEdges={heldEdges}
              lit={lit}
              pre={!drawn}
              onScope={onScope}
            />
            <g ref={marksHost} aria-hidden="true" />
          </svg>
          <div ref={nodesHost}>
            {model.nodes.map((node) => {
              const r = layout.rects.get(node.id);
              if (!r) return null;
              const touched = model.edges.some((e) => (e.from === node.id || e.to === node.id) && lit?.has(e.id));
              const pressed = scope?.kind === "node" && scope.id === node.id;
              return (
                <button
                  key={node.id}
                  type="button"
                  data-node={node.id}
                  aria-pressed={pressed}
                  onClick={() => onScope(pressed ? null : { kind: "node", id: node.id })}
                  className={cn(
                    "node",
                    node.kind === "hub" && "hub",
                    node.status === "unreachable" && "down",
                    layout.vertical && node.kind === "client" && "compact",
                    anyFocus && !touched && "dim",
                  )}
                  style={{ left: r.x, top: r.y, width: r.w, height: r.h }}
                  aria-label={node.kind === "hub" ? `${node.label}. ${heldCount} ctx.ask parked.` : undefined}
                >
                  <span className="nm">{node.label}</span>
                  {node.kind === "hub" ? (
                    <>
                      <span className="mt">{node.meta}</span>
                      <ul>
                        <li>
                          <span>Workspace agents</span>
                          <b>{model.workspace.length}</b>
                        </li>
                        <li>
                          <span>A2A peers</span>
                          <b>
                            {model.external.length}
                            {downCount > 0 ? ` · ${downCount} down` : ""}
                          </b>
                        </li>
                        <li className={heldCount > 0 ? "parked" : undefined}>
                          <span>ctx.ask parked</span>
                          <b>{heldCount}</b>
                        </li>
                      </ul>
                    </>
                  ) : (
                    <span className={cn("mt", node.metaMono && "mono")}>
                      {node.status === "unreachable" ? `${node.meta} · unreachable` : node.meta}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          {ask && placement ? (
            <div
              ref={askEl}
              key={askKey}
              role="group"
              aria-labelledby="ask-title"
              data-state={askState}
              className={cn("ask", placement.below && "below", ask.kind !== "live" && "settled", askDim && "dim")}
              style={{
                left: placement.left,
                top: placement.top,
                width: placement.width ?? undefined,
                maxWidth: layout ? layout.W - placement.left - 12 : undefined,
                ["--ox" as string]: `${placement.ox}px`,
              }}
            >
              <AskBody ask={ask} now={now} onAnswer={onAnswer} onReadMessage={onReadMessage} onRunGoverned={onRunGoverned} />
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function AskBody({
  ask,
  now,
  onAnswer,
  onReadMessage,
  onRunGoverned,
}: {
  readonly ask: AskView;
  readonly now: number;
  readonly onAnswer: (kind: "approve" | "deny") => void;
  readonly onReadMessage: () => void;
  readonly onRunGoverned: () => void;
}) {
  if (ask.kind === "settled") {
    return (
      <>
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
          {ask.approved ? (
            <path d="M2.5 7.5l3 3 6-7" fill="none" stroke="#0b7a35" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          ) : (
            <path d="M3.5 3.5l7 7M10.5 3.5l-7 7" fill="none" stroke="#50617a" strokeWidth="1.6" strokeLinecap="round" />
          )}
        </svg>
        <span id="ask-title" role="status">
          {ask.approved ? (
            <>
              <b>Delegated</b> to {ask.peer.label}
            </>
          ) : (
            <>
              <b>Kept in workspace.</b> Nothing left.
            </>
          )}{" "}
          · {clock(ask.at)}
        </span>
      </>
    );
  }
  if (ask.kind === "parked") {
    return (
      <span id="ask-title">
        <b>Held</b> at the boundary ·{" "}
        {ask.sample ? (
          <>
            sample hop ·{" "}
            <button type="button" className="linkbtn" onClick={onRunGoverned}>
              Run a governed delegation
            </button>
          </>
        ) : (
          "waiting on the session that raised it"
        )}
      </span>
    );
  }
  const busy = ask.sending !== null || ask.sent;
  return (
    <>
      <h3 id="ask-title">
        {ask.title.replace(/\.?$/, ".")} <span>Send this task to {ask.peer.label}?</span>
      </h3>
      {ask.peer.peer ? <p className="url">{ask.peer.peer.rpcUrl}</p> : null}
      {ask.why ? <p className="why">{ask.why}</p> : null}
      <p className="meta">
        {ask.verdict ? (
          <>
            Verifier <b>{ask.verdict.verdict}</b>
            {ask.verdict.risk !== null ? `, risk ${ask.verdict.risk.toFixed(2)}` : ""} ·{" "}
          </>
        ) : null}
        {ask.heldSince !== null ? (
          <>
            parked <b>{fmtParked(ask.heldSince, now)}</b>
            {ask.message ? " · " : ""}
          </>
        ) : null}
        {ask.message ? (
          <button type="button" className="linkbtn" onClick={onReadMessage}>
            Read the {ask.message.length}-char message
          </button>
        ) : null}
      </p>
      <div className="acts">
        <button
          type="button"
          className="btn primary"
          data-answer="approve"
          aria-keyshortcuts="Y"
          data-agent-confirm=""
          disabled={busy}
          onClick={() => onAnswer("approve")}
        >
          {ask.sending === "approve" ? "Delegating" : "Delegate"}
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden className="arrow">
            <path className="shaft" d="M0 5h7" stroke="currentColor" strokeWidth="1.6" />
            <path className="head" d="M1 1l4 4-4 4" stroke="currentColor" strokeWidth="1.6" fill="none" />
          </svg>
          <kbd>Y</kbd>
        </button>
        <button
          type="button"
          className="btn outline"
          data-answer="deny"
          aria-keyshortcuts="N"
          data-agent-confirm=""
          disabled={busy}
          onClick={() => onAnswer("deny")}
        >
          Keep in workspace<kbd>N</kbd>
        </button>
      </div>
      {ask.sent && ask.sending === null ? <p className="foot">Answer sent. Waiting for the hub to apply it.</p> : null}
      {ask.error ? (
        <p role="alert" className="err">
          {ask.error}
        </p>
      ) : null}
    </>
  );
}

/** Bundles of fine strands per hop; count and spread read from the traffic in the window. */
function Strands({
  uid,
  layout,
  model,
  traffic,
  heldEdges,
  lit,
  pre,
  onScope,
}: {
  readonly uid: string;
  readonly layout: FlowLayout;
  readonly model: MeshModel;
  readonly traffic: ReadonlyMap<string, EdgeTraffic>;
  readonly heldEdges: ReadonlySet<string>;
  readonly lit: ReadonlySet<string> | null;
  readonly pre: boolean;
  readonly onScope: (scope: Scope) => void;
}) {
  const { W, H, vertical, zone } = layout;
  const clipIn = `${uid}-in`;
  const clipOut = `${uid}-out`;
  return (
    <>
      <defs>
        <clipPath id={clipOut}>
          <path
            clipRule="evenodd"
            d={`M-10 -10H${W + 10}V${H + 10}H-10Z M${zone.x0} ${zone.y0}V${zone.y1}H${zone.x1}V${zone.y0}Z`}
          />
        </clipPath>
        <clipPath id={clipIn}>
          <rect x={-10} y={-10} width={vertical ? W + 20 : zone.x1 + 10} height={vertical ? zone.y1 + 10 : H + 20} />
        </clipPath>
        {model.edges.map((edge, i) => {
          const c = layout.curves.get(edge.id);
          if (!c) return null;
          const meta = protocolMeta(edge.protocol);
          return (
            <linearGradient key={edge.id} id={`${uid}-g${i}`} gradientUnits="userSpaceOnUse" x1={c.p0[0]} y1={c.p0[1]} x2={c.p3[0]} y2={c.p3[1]}>
              <stop offset={0} stopColor={meta.a} />
              <stop offset={0.55} stopColor={meta.b} />
              <stop offset={1} stopColor={meta.a} />
            </linearGradient>
          );
        })}
      </defs>
      <rect className="zone" x={zone.x0 + 0.5} y={zone.y0 + 0.5} width={zone.x1 - zone.x0} height={zone.y1 - zone.y0} rx={6} />
      <text className="zone-label" x={zone.x0 + 16} y={vertical ? zone.y1 - 14 : zone.y0 + 24}>
        Workspace trust zone
      </text>
      {!vertical ? (
        <text className="zone-note" x={zone.x0 + 16} y={zone.y1 - 16}>
          Caller identity forwarded inside, never outside
        </text>
      ) : null}
      <g className={pre ? "pre" : undefined}>
        {model.edges.map((edge, i) => {
          const c = layout.curves.get(edge.id);
          if (!c) return null;
          return (
            <Edge
              key={edge.id}
              edge={edge}
              curve={c}
              gradient={`url(#${uid}-g${i})`}
              clipIn={`url(#${clipIn})`}
              clipOut={`url(#${clipOut})`}
              model={model}
              count={traffic.get(edge.id)?.count ?? 0}
              held={heldEdges.has(edge.id)}
              vertical={vertical}
              W={W}
              dim={lit !== null && !lit.has(edge.id)}
              hot={lit !== null && lit.has(edge.id)}
              onScope={onScope}
            />
          );
        })}
      </g>
      {model.edges.map((edge) => {
        const gate = layout.curves.get(edge.id)?.gate;
        if (!gate) return null;
        return (
          <rect
            key={edge.id}
            className={cn("gate", heldEdges.has(edge.id) && "held")}
            x={gate.x - 4.5}
            y={gate.y - 4.5}
            width={9}
            height={9}
            transform={`rotate(45 ${gate.x} ${gate.y})`}
          />
        );
      })}
    </>
  );
}

function Edge({
  edge,
  curve,
  gradient,
  clipIn,
  clipOut,
  model,
  count,
  held,
  vertical,
  W,
  dim,
  hot,
  onScope,
}: {
  readonly edge: MeshEdge;
  readonly curve: Curve;
  readonly gradient: string;
  readonly clipIn: string;
  readonly clipOut: string;
  readonly model: MeshModel;
  readonly count: number;
  readonly held: boolean;
  readonly vertical: boolean;
  readonly W: number;
  readonly dim: boolean;
  readonly hot: boolean;
  readonly onScope: (scope: Scope) => void;
}) {
  const meta = protocolMeta(edge.protocol);
  const from = model.byId.get(edge.from);
  const to = model.byId.get(edge.to);
  const unreachable = to?.status === "unreachable";
  // A held hop keeps its protocol strand even when the peer is down: the hold is the news.
  const dead = unreachable && !held;
  const d = pathD(curve);

  const strands = useMemo(() => {
    if (dead || count === 0) return [];
    const n = Math.min(3 + count * 2, 13);
    const spread = Math.min(4 + count * 2.4, 16);
    const r = seeded(edge.id.length * 131 + 17);
    const delay = edge.from === model.hub.id ? 260 : 0;
    return Array.from({ length: n }, (_, i) => {
      const u = n === 1 ? 0.5 : i / (n - 1);
      const off = (u - 0.5) * 2 * spread + (r() - 0.5) * 2;
      const fade = Math.min(1, u / 0.18, (1 - u) / 0.18) * 0.55 + 0.45;
      return {
        d: pathD(curve, off),
        width: (0.7 + r() * 0.9).toFixed(2),
        opacity: ((0.4 + r() * 0.5) * fade).toFixed(2),
        delay: delay + i * 18,
      };
    });
  }, [curve, count, dead, edge.id, edge.from, model.hub.id]);

  const note = held ? "held at the boundary" : unreachable ? "unreachable" : count === 0 ? "idle" : `${count}`;
  const label = (() => {
    if (vertical) return null;
    const client = edge.to === model.hub.id && curve.o === "h";
    const lt = edge.external ? 0.8 : edge.from === model.hub.id ? 0.5 : 0.7;
    const [px, py] = bez(curve, lt);
    if (client) {
      // Right-aligned against the hub's left edge so "A2A · idle" never runs under the card.
      const down = curve.p3[1] >= curve.p0[1];
      return { x: curve.p3[0] - 8, y: py + (down ? -10 : 18), anchor: "end" as const };
    }
    if (curve.o === "v") return { x: px + 12, y: py + 4, anchor: "start" as const };
    // External peers: right-aligned just left of the peer card, under the strand's end.
    if (edge.external) return { x: curve.p3[0] - 10, y: curve.p3[1] + 20, anchor: "end" as const };
    return { x: Math.min(px, W - 90), y: py + 22, anchor: "middle" as const };
  })();

  const scope = () => onScope({ kind: "edge", id: edge.id });
  return (
    <g
      className={cn("edge", dim && "dim", hot && "hot")}
      tabIndex={0}
      role="button"
      aria-label={`${from?.label ?? edge.from} to ${to?.label ?? edge.to}, ${meta.label}, ${count} envelopes in 15 minutes${
        unreachable ? ", peer unreachable" : ""
      }${held ? ", one held for approval" : ""}`}
      onClick={scope}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          scope();
        }
      }}
    >
      {dead ? (
        <path className="quiet" d={d} stroke="#c4cfdc" strokeDasharray="1 5" />
      ) : count === 0 ? (
        <path className="quiet" d={d} stroke={gradient} strokeDasharray="4 6" opacity={0.75} />
      ) : (
        <>
          <g clipPath={held ? clipIn : undefined}>
            {strands.map((s, i) => (
              <path
                key={i}
                className="strand"
                d={s.d}
                stroke={gradient}
                pathLength={1}
                strokeWidth={s.width}
                opacity={s.opacity}
                style={{ transitionDelay: `${s.delay}ms` }}
              />
            ))}
          </g>
          {held ? <path className="quiet" d={d} stroke={gradient} strokeDasharray="4 6" clipPath={clipOut} /> : null}
        </>
      )}
      <path className="hit" d={d} />
      {label ? (
        <text className="elabel" x={label.x} y={label.y} textAnchor={label.anchor}>
          {meta.label}
          <tspan className="c"> · {note}</tspan>
        </text>
      ) : null}
      {[curve.p0, curve.p3].map(([x, y], i) => (
        <rect key={i} className="port" x={x - 2.5} y={y - 2.5} width={5} height={5} rx={1} />
      ))}
    </g>
  );
}
