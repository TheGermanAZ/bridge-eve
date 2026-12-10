"use client";

import { Tabs, TabsIndicator, TabsList, TabsTab } from "@ui-sdk/react/tabs";
import { track } from "@vercel/analytics";
import { APPROVE_OPTION_ID, DENY_OPTION_ID } from "eve/events";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { BRIDGE_ROUTES, type ProtocolEnvelope, type ProtocolKind } from "@/lib/contracts";

import { mountAgentBridge } from "../_lib/agent-bridge";
import { approvalGranted } from "../_lib/approval";
import { ConnectDrawer, isConnectTab, type ConnectTab } from "./connect-drawer";
import { EnvelopeLog, type HeldDetail } from "./envelope-log";
import { HubChat, useHub } from "./hub-chat";
import { MeshFlow, type AskView, type MeshFlowHandle, type Scope } from "./mesh-flow";
import { buildMesh, edgeTraffic, heldEnvelopes, routeEnvelope, type MeshModel } from "./mesh-graph";
import { PeerRegistry, type PeerPreset } from "./peer-registry";
import { clockTime, FILTER_LANES, isProtocol, protocolMeta } from "./protocol-meta";
import { Swatch } from "./ui";
import { useMesh } from "./use-mesh";

const PRESETS: readonly PeerPreset[] = [
  { slug: "analyst", name: "analyst", path: BRIDGE_ROUTES.analystA2A, blurb: "Code Mode data analysis" },
  { slug: "verifier", name: "verifier", path: BRIDGE_ROUTES.verifierA2A, blurb: "Compliance verification" },
];

const WINDOW_MS = 15 * 60_000;
const FRESH_MS = 1200;
const SETTLED_MS = 4200;

type Lane = ProtocolKind | "all";
const LANES: readonly Lane[] = ["all", ...FILTER_LANES];

const GOVERNED_PROMPT =
  "Delegate a task across the trust boundary to an external A2A peer. Before any data leaves the workspace, ask me for approval with ctx.ask, showing exactly which peer, which tool, and which principal will be forwarded.";

function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function scrollIntoView(el: Element | null) {
  el?.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "nearest" });
}

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
}

function inputOf(call: { readonly input?: unknown } | undefined): Record<string, unknown> {
  return call?.input && typeof call.input === "object" ? (call.input as Record<string, unknown>) : {};
}

/** The external hop a ctx.ask is about: its `peerSlug`, or the peer behind an `a2a_<slug>` tool. */
function askedEdge(model: MeshModel, call: { readonly name: string; readonly input?: unknown } | undefined): string | null {
  const slug = inputOf(call).peerSlug;
  const node =
    (typeof slug === "string" ? model.external.find((n) => n.id === slug) : undefined) ??
    model.external.find((n) => n.peer?.generatedToolName === call?.name);
  return node ? `${model.hub.id}>${node.id}` : null;
}

function touches(model: MeshModel, envelope: ProtocolEnvelope, scope: NonNullable<Scope>): boolean {
  const segments = routeEnvelope(model, envelope);
  if (scope.kind === "edge") return segments.some((s) => s.edgeId === scope.id);
  return segments.some((s) => s.edgeId.split(">").includes(scope.id));
}

export function Studio({ initialSessionId }: { readonly initialSessionId?: string }) {
  const [lane, setLane] = useState<Lane>("all");
  const [scope, setScope] = useState<Scope>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [connectTab, setConnectTab] = useState<ConnectTab>("acp");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [expandedSlug, setExpandedSlug] = useState<string | null>(null);
  const [focusSignal, setFocusSignal] = useState(0);
  const [origin, setOrigin] = useState("");
  const [freshIds, setFreshIds] = useState<ReadonlySet<string>>(() => new Set());
  const [now, setNow] = useState(() => Date.now());
  const [sending, setSending] = useState<"approve" | "deny" | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  const [settled, setSettled] = useState<{ edgeId: string; approved: boolean; at: number } | null>(null);
  const flow = useRef<MeshFlowHandle>(null);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  useEffect(() => setOrigin(window.location.origin), []);
  // Lets an agent read and operate the page's ui-sdk controls (protocol lanes, connect tabs, peer
  // rows) through `snapshot` / `act` / `query`, and over WebMCP where the browser has it.
  useEffect(() => mountAgentBridge(), []);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    const pending = timers.current;
    return () => {
      clearInterval(t);
      for (const x of pending) clearTimeout(x);
    };
  }, []);

  const later = useCallback((fn: () => void, ms: number) => {
    const t = setTimeout(() => {
      timers.current.delete(t);
      fn();
    }, ms);
    timers.current.add(t);
  }, []);

  // New envelopes travel the mesh in arrival order, a beat apart, and flash in the column.
  const onNewEnvelopes = useCallback(
    (envelopes: readonly ProtocolEnvelope[]) => {
      envelopes.forEach((e, i) => later(() => flow.current?.play(e), i * 280));
      const ids = envelopes.map((e) => e.envelopeId);
      setFreshIds((cur) => new Set([...cur, ...ids]));
      setNow(Date.now());
      later(() => setFreshIds((cur) => new Set([...cur].filter((id) => !ids.includes(id)))), FRESH_MS);
    },
    [later],
  );

  const mesh = useMesh(onNewEnvelopes);
  const model = useMemo(() => buildMesh(mesh.topology, mesh.peers), [mesh.topology, mesh.peers]);
  const peerTools = useMemo(() => mesh.peers.map((p) => p.generatedToolName), [mesh.peers]);
  const { refresh } = mesh;
  const hub = useHub({ initialSessionId, peerTools, onTurnSettled: () => void refresh() });

  const recent = useMemo(() => mesh.envelopes.filter((e) => now - Date.parse(e.timestamp) <= WINDOW_MS), [mesh.envelopes, now]);
  const traffic = useMemo(() => edgeTraffic(model, recent), [model, recent]);
  const counts = useMemo(() => {
    const map = new Map<ProtocolKind, number>();
    for (const e of recent) map.set(e.protocol, (map.get(e.protocol) ?? 0) + 1);
    return map;
  }, [recent]);

  // ---------- holds at the boundary ----------
  const held = useMemo(() => heldEnvelopes(mesh.envelopes), [mesh.envelopes]);
  const heldIds = useMemo(() => new Set(held.map((e) => e.envelopeId)), [held]);
  const edgeOfEnvelope = useCallback(
    (e: ProtocolEnvelope) => routeEnvelope(model, e).find((s) => model.edges.find((x) => x.id === s.edgeId)?.external)?.edgeId ?? null,
    [model],
  );
  const pending = hub.pendingApproval;
  const pendingEdge = useMemo(() => {
    if (!pending) return null;
    return askedEdge(model, pending.call) ?? (held[0] ? edgeOfEnvelope(held[0]) : null) ?? model.edges.find((e) => e.external)?.id ?? null;
  }, [pending, model, held, edgeOfEnvelope]);
  const heldEdges = useMemo(() => {
    const set = new Set<string>();
    for (const e of held) {
      const id = edgeOfEnvelope(e);
      if (id) set.add(id);
    }
    if (pendingEdge) set.add(pendingEdge);
    return set;
  }, [held, edgeOfEnvelope, pendingEdge]);
  const liveHeld = pendingEdge ? held.find((e) => edgeOfEnvelope(e) === pendingEdge) : undefined;

  // A decided ask shows its outcome on the strand for a moment, then leaves.
  const lastPending = useRef<{ id: string; edgeId: string } | null>(null);
  useEffect(() => {
    if (pending && pendingEdge) {
      lastPending.current = { id: pending.interactionId, edgeId: pendingEdge };
      return;
    }
    const prev = lastPending.current;
    const latest = hub.latestApproval;
    if (!prev || !latest || latest.interactionId !== prev.id || latest.status !== "settled") return;
    lastPending.current = null;
    setSettled({ edgeId: prev.edgeId, approved: approvalGranted(latest), at: Date.now() });
    later(() => setSettled(null), SETTLED_MS);
  }, [pending, pendingEdge, hub.latestApproval, later]);
  useEffect(() => {
    setSending(null);
    setAskError(null);
  }, [pending?.interactionId]);

  const askInput = inputOf(pending?.call);
  const askMessage = typeof askInput.message === "string" ? askInput.message : null;
  const askWhy = typeof askInput.justification === "string" ? askInput.justification : null;

  const ask: AskView | null = useMemo(() => {
    const peerOf = (edgeId: string) => model.byId.get(edgeId.split(">")[1] ?? "");
    if (pending && pendingEdge) {
      const peer = peerOf(pendingEdge);
      if (!peer) return null;
      const heldAt = liveHeld ? Date.parse(liveHeld.timestamp) : null;
      const verdictEnvelope = mesh.envelopes.find(
        (e) => e.target === "verifier" && e.payloadPreview?.verdict !== undefined && (heldAt === null || Date.parse(e.timestamp) <= heldAt),
      );
      const v = verdictEnvelope?.payloadPreview;
      return {
        kind: "live",
        edgeId: pendingEdge,
        peer,
        title: pending.request.title ?? "Approve external delegation",
        why: askWhy ?? (pending.request.title ? (pending.request.prompt.split("\n")[0] ?? null) : null),
        message: askMessage,
        verdict: v ? { verdict: String(v.verdict), risk: typeof v.riskScore === "number" ? v.riskScore : null } : null,
        heldSince: heldAt,
        sent: pending.answer !== undefined,
        sending,
        error: askError,
      };
    }
    if (settled) {
      const peer = peerOf(settled.edgeId);
      return peer ? { kind: "settled", edgeId: settled.edgeId, peer, approved: settled.approved, at: settled.at } : null;
    }
    const first = held[0];
    const edgeId = first ? edgeOfEnvelope(first) : null;
    const peer = edgeId ? peerOf(edgeId) : undefined;
    return first && edgeId && peer ? { kind: "parked", edgeId, peer, sample: first.isSample === true } : null;
  }, [pending, pendingEdge, model, liveHeld, mesh.envelopes, askWhy, askMessage, sending, askError, settled, held, edgeOfEnvelope]);

  const answer = useCallback(
    async (kind: "approve" | "deny") => {
      if (!pending || sending) return;
      const options = pending.request.options ?? [];
      const option =
        kind === "approve"
          ? (options.find((o) => o.id === "approve" || o.style === "primary")?.id ?? APPROVE_OPTION_ID)
          : (options.find((o) => o.id === "deny" || o.style === "danger")?.id ?? DENY_OPTION_ID);
      setSending(kind);
      setAskError(null);
      try {
        await hub.respond([{ interactionId: pending.interactionId, optionId: option }]);
        track("approval_decided", { decision: kind, tool: pending.call?.name ?? null });
      } catch (err) {
        setAskError(err instanceof Error ? err.message : String(err));
      } finally {
        setSending(null);
      }
    },
    [pending, sending, hub],
  );

  const reviewHold = useCallback(() => {
    const target = document.querySelector<HTMLElement>('[data-answer="approve"]') ?? document.querySelector<HTMLElement>(".ask");
    scrollIntoView(document.querySelector(".mesh"));
    target?.focus({ preventScroll: true });
  }, []);

  // ---------- focus: lane, scope, selection ----------
  const selected = selectedId ? mesh.envelopes.find((e) => e.envelopeId === selectedId) : undefined;
  const lit = useMemo<ReadonlySet<string> | null>(() => {
    if (selected) return new Set(routeEnvelope(model, selected).map((s) => s.edgeId));
    if (lane === "all" && !scope) return null;
    return new Set(
      model.edges
        .filter((e) => lane === "all" || e.protocol === lane)
        .filter((e) => !scope || (scope.kind === "edge" ? e.id === scope.id : e.from === scope.id || e.to === scope.id))
        .map((e) => e.id),
    );
  }, [selected, lane, scope, model]);

  const visible = useMemo(
    () =>
      mesh.envelopes.filter((e) => (lane === "all" || e.protocol === lane) && (!scope || touches(model, e, scope))),
    [mesh.envelopes, lane, scope, model],
  );

  const chooseLane = useCallback((next: Lane) => {
    setLane(next);
    setSelectedId(null);
    track("protocol_filter_changed", { protocol: next });
  }, []);
  const chooseScope = useCallback((next: Scope) => {
    setScope(next);
    setSelectedId(null);
  }, []);

  const moveSelection = useCallback(
    (dir: 1 | -1) => {
      if (visible.length === 0) return;
      const i = visible.findIndex((e) => e.envelopeId === selectedId);
      const next = visible[Math.max(0, Math.min(visible.length - 1, i < 0 ? 0 : i + dir))]!;
      setSelectedId(next.envelopeId);
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-id="${CSS.escape(next.envelopeId)}"]`)?.focus({ preventScroll: true }));
    },
    [visible, selectedId],
  );

  const readMessage = useCallback(() => {
    if (!liveHeld) return;
    setLane("all");
    setScope(null);
    setSelectedId(liveHeld.envelopeId);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-id="${CSS.escape(liveHeld.envelopeId)}"]`)?.focus());
  }, [liveHeld]);

  const askHub = useCallback(() => {
    scrollIntoView(document.getElementById("hub-desk"));
    setFocusSignal((n) => n + 1);
  }, []);
  const runGoverned = useCallback(() => {
    void hub.send(GOVERNED_PROMPT, "preset");
    scrollIntoView(document.getElementById("hub-desk"));
  }, [hub]);

  const openConnect = useCallback((tab?: ConnectTab) => {
    if (tab) setConnectTab(tab);
    setDrawerOpen(true);
  }, []);

  const { peers, registerPeer } = mesh;
  const inspectPeer = useCallback(
    (slug: string) => {
      setExpandedSlug(slug);
      requestAnimationFrame(() => scrollIntoView(document.getElementById(`peer-${slug}`) ?? document.getElementById("hub-desk")));
      if (peers.some((p) => p.slug === slug)) return;
      const preset = PRESETS.find((p) => p.slug === slug);
      if (preset) void registerPeer({ url: preset.path, slug: preset.slug, name: preset.name });
    },
    [peers, registerPeer],
  );

  const replay = useCallback((e: ProtocolEnvelope) => {
    flow.current?.play({ ...e, status: e.status === "awaiting_approval" ? "ok" : e.status });
    track("envelope_replayed", { protocol: e.protocol });
  }, []);

  // ---------- keyboard ----------
  const keys = useRef({ chooseLane, moveSelection, answer, pending, selectedId, scope, drawerOpen });
  keys.current = { chooseLane, moveSelection, answer, pending, selectedId, scope, drawerOpen };
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const k = keys.current;
      if (ev.metaKey || ev.ctrlKey || ev.altKey || k.drawerOpen || isTyping(ev.target)) return;
      const key = ev.key;
      if (/^[1-5]$/.test(key)) {
        ev.preventDefault();
        k.chooseLane(LANES[Number(key) - 1]!);
        return;
      }
      const inLanes = (ev.target as HTMLElement | null)?.closest?.(".lanes");
      if ((key === "j" || key === "ArrowDown") && !inLanes) {
        ev.preventDefault();
        k.moveSelection(1);
      } else if ((key === "k" || key === "ArrowUp") && !inLanes) {
        ev.preventDefault();
        k.moveSelection(-1);
      } else if ((key === "y" || key === "Y") && k.pending) {
        ev.preventDefault();
        void k.answer("approve");
      } else if ((key === "n" || key === "N") && k.pending) {
        ev.preventDefault();
        void k.answer("deny");
      } else if (key === "Escape") {
        if (k.selectedId) setSelectedId(null);
        else if (k.scope) setScope(null);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // ---------- copy ----------
  const peerCount = mesh.peers.length;
  const clientCount = model.clients.length;
  const scopeNode = scope?.kind === "node" ? model.byId.get(scope.id) : undefined;
  const scopeLine: ReactNode = scope ? (
    <>
      <span>
        Envelopes{" "}
        {scopeNode ? (
          <>
            through <b>{scopeNode.label}</b>
          </>
        ) : (
          <>
            on <b>{scope.id.replace(">", " → ")}</b>
          </>
        )}
      </span>
      <button type="button" className="linkbtn" onClick={() => chooseScope(null)}>
        Show all
      </button>
      <kbd aria-hidden>Esc</kbd>
      {scopeNode?.kind === "client" && isConnectTab(scopeNode.protocols[0] ?? null) ? (
        <button type="button" className="linkbtn push" onClick={() => openConnect(scopeNode.protocols[0] as ConnectTab)}>
          Connect one
        </button>
      ) : scopeNode?.kind === "hub" ? (
        <button type="button" className="linkbtn push" onClick={askHub}>
          Ask the hub
        </button>
      ) : scopeNode?.peer ? (
        <button type="button" className="linkbtn push" onClick={() => inspectPeer(scopeNode.id)}>
          Agent Card
        </button>
      ) : null}
    </>
  ) : mesh.envelopesPaused ? (
    <>
      <span>
        <b>Paused.</b> {mesh.heldEnvelopeCount === 1 ? "1 new hop" : `${mesh.heldEnvelopeCount} new hops`} waiting.
      </span>
      <button type="button" className="linkbtn push" onClick={() => mesh.setEnvelopesPaused(false)}>
        Resume
      </button>
    </>
  ) : (
    <>
      <span>
        {pending ? (
          <>
            <b>1 hand-off</b> is waiting at the trust boundary.
          </>
        ) : (
          "Every hop the hub recorded, newest first."
        )}
      </span>
      <button type="button" className="linkbtn push" onClick={() => mesh.setEnvelopesPaused(true)}>
        Pause
      </button>
    </>
  );

  const empty =
    mesh.connection === "connecting" ? (
      "Loading envelopes from the hub."
    ) : mesh.connection === "offline" ? (
      <>
        The hub&apos;s envelope route is not answering. Start the app with <code>pnpm dev</code> so withEve mounts{" "}
        <code>{BRIDGE_ROUTES.hubMeshEnvelopes}</code>.
      </>
    ) : lane !== "all" ? (
      `No ${protocolMeta(lane).label} envelopes here yet. They appear as the hub records each hop.`
    ) : (
      "No envelopes on this part of the mesh yet. They appear as the hub records each hop."
    );

  const live: HeldDetail | null = liveHeld ? { envelopeId: liveHeld.envelopeId, why: askWhy, message: askMessage } : null;

  return (
    <div className="app">
      <header className="bar">
        <h1>
          Protocol mesh{" "}
          <span>
            across {clientCount} {clientCount === 1 ? "client" : "clients"} and {peerCount} {peerCount === 1 ? "peer" : "peers"}
          </span>
        </h1>
        <Tabs className="lanes-wrap" value={lane} onValueChange={(v) => chooseLane(isProtocol(v) ? v : "all")}>
          <TabsList aria-label="Filter by protocol" className="lanes">
            <TabsIndicator className="lane-bar" />
            {LANES.map((l, i) => (
              <TabsTab key={l} value={l} className="lane" title={`Press ${i + 1}`} aria-keyshortcuts={String(i + 1)}>
                <Swatch protocol={l} />
                {l === "all" ? "All" : protocolMeta(l).label}
                <span className="n">{l === "all" ? recent.length : (counts.get(l) ?? 0)}</span>
              </TabsTab>
            ))}
          </TabsList>
        </Tabs>
        <p className="store">
          {mesh.connection === "offline" ? (
            <span title={mesh.lastError ?? undefined}>
              <b>Hub offline</b> ·{" "}
              <button type="button" className="linkbtn" onClick={() => void refresh()}>
                Retry
              </button>
            </span>
          ) : (
            <span title={mesh.lastError ?? undefined}>
              <b>{mesh.storageBackend === "vercel-blob" ? "Vercel Blob" : mesh.storageBackend === "local" ? "Local store" : "Connecting"}</b>
              {mesh.lastSyncedAt ? ` · updated ${clockTime(new Date(mesh.lastSyncedAt).toISOString())}` : ""}
              {mesh.connection === "degraded" ? " · degraded" : ""}
            </span>
          )}
          <button type="button" className="linkbtn" onClick={() => openConnect()}>
            Connect a client
          </button>
        </p>
      </header>

      <main className="stage">
        <MeshFlow
          ref={flow}
          model={model}
          traffic={traffic}
          heldEdges={heldEdges}
          lit={lit}
          scope={scope}
          ask={ask}
          onScope={chooseScope}
          onAnswer={(kind) => void answer(kind)}
          onReadMessage={readMessage}
          onRunGoverned={runGoverned}
        />
        <aside className="log" aria-labelledby="log-title">
          <div className="log-head">
            <h2 id="log-title">
              Envelopes <span>{recent.length} in 15 min</span>
              <span className="keys" aria-hidden>
                <kbd>J</kbd>
                <kbd>K</kbd>
              </span>
            </h2>
            <div className="scope">{scopeLine}</div>
          </div>
          <EnvelopeLog
            envelopes={visible}
            allEnvelopes={mesh.envelopes}
            selectedId={selectedId}
            onSelect={setSelectedId}
            heldIds={heldIds}
            live={live}
            freshIds={freshIds}
            empty={empty}
            now={now}
            onReplay={replay}
            onReviewHold={reviewHold}
          />
        </aside>
      </main>

      <section id="hub-desk" className="desk" aria-label="Hub and peers">
        <div className="desk-col">
          <h2>
            Ask the hub. <span>It fans work out to the workspace agents, and anything that leaves waits at the boundary above.</span>
          </h2>
          <HubChat hub={hub} focusSignal={focusSignal} onReviewHold={reviewHold} />
        </div>
        <div className="desk-col">
          <h2>
            Peers. <span>Every agent the hub can call, and the tool it calls it through.</span>
          </h2>
          <PeerRegistry
            peers={mesh.peers}
            presets={PRESETS}
            expandedSlug={expandedSlug}
            onExpand={setExpandedSlug}
            registerPeer={mesh.registerPeer}
            removePeer={mesh.removePeer}
          />
        </div>
      </section>

      <ConnectDrawer
        open={drawerOpen}
        tab={connectTab}
        origin={origin}
        onTab={(tab) => {
          setConnectTab(tab);
          setDrawerOpen(true);
        }}
        onClose={() => setDrawerOpen(false)}
      />
    </div>
  );
}
