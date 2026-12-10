"use client";

import { track } from "@vercel/analytics";
import { LayoutGrid, Pause, Play, Plug, RefreshCw, Sun } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { BRIDGE_ROUTES, type ProtocolEnvelope, type ProtocolKind } from "@/lib/contracts";
import { cn } from "@/lib/utils";

import { mountAgentBridge } from "../_lib/agent-bridge";
import { applyFinish, currentFinish, readStoredFinish, type Finish } from "../_lib/finish";
import { buildMeshHealthSpec } from "../_lib/gen-ui";
import { focusGovernanceApproval, type GovernanceState } from "./approval-card";
import { ConnectDeck, ConnectDrawer, type ConnectTab } from "./connect-drawer";
import { EnvelopeInspector, EnvelopeTable, ProtocolFilter } from "./envelope-stream";
import { GenUiRenderer } from "./gen-ui-renderer";
import { HubChat } from "./hub-chat";
import { buildGraph, envelopesOnEdge } from "./mesh-graph";
import { PeerRegistry, type PeerPreset } from "./peer-registry";
import { protocolMeta, relativeTime } from "./protocol-meta";
import { SelectionStrip, TopologyGraph, type GateState, type HopPulse, type SchematicSelection } from "./topology-graph";
import { IconButton, Panel, studioButton } from "./ui";
import { useMesh, type MeshConnection } from "./use-mesh";

const PRESETS: readonly PeerPreset[] = [
  { slug: "analyst", name: "analyst", path: BRIDGE_ROUTES.analystA2A, blurb: "Code Mode data analysis" },
  { slug: "verifier", name: "verifier", path: BRIDGE_ROUTES.verifierA2A, blurb: "Compliance verification" },
];

const MAX_PULSES = 24;
const FRESH_MS = 2600;

function scrollToId(id: string) {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.getElementById(id)?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "nearest" });
}

export function Studio({ initialSessionId }: { readonly initialSessionId?: string }) {
  const [pulses, setPulses] = useState<readonly HopPulse[]>([]);
  const [freshIds, setFreshIds] = useState<ReadonlySet<string>>(() => new Set());
  const [protocolFilter, setProtocolFilter] = useState<ProtocolKind | null>(null);
  const [selection, setSelection] = useState<SchematicSelection>({ kind: "node", id: "hub" });
  const [selectedEnvelopeId, setSelectedEnvelopeId] = useState<string | null>(null);
  const [connectTab, setConnectTab] = useState<ConnectTab>("acp");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [registryOpen, setRegistryOpen] = useState(false);
  const [expandedSlug, setExpandedSlug] = useState<string | null>(null);
  const [governance, setGovernance] = useState<GovernanceState>("idle");
  const [focusSignal, setFocusSignal] = useState(0);
  const [origin, setOrigin] = useState("");
  const freshTimers = useRef(new Set<ReturnType<typeof setTimeout>>());

  useEffect(() => setOrigin(window.location.origin), []);
  // Lets an agent read and operate the studio's ui-sdk controls (protocol filter, connect tabs,
  // peer registry) through `snapshot` / `act` / `query`, and over WebMCP where the browser has it.
  useEffect(() => mountAgentBridge(), []);
  useEffect(() => {
    const timers = freshTimers.current;
    return () => {
      for (const t of timers) clearTimeout(t);
    };
  }, []);

  const enqueue = useCallback((envelopes: readonly ProtocolEnvelope[], replay = false) => {
    const stamp = Date.now();
    setPulses((cur) =>
      [
        ...cur,
        ...envelopes.map((envelope, i) => ({
          key: `${envelope.envelopeId}:${replay ? `replay-${stamp}` : "live"}:${i}`,
          envelope,
        })),
      ].slice(-MAX_PULSES),
    );
    if (!replay) {
      const ids = envelopes.map((e) => e.envelopeId);
      setFreshIds((cur) => new Set([...cur, ...ids]));
      const timer = setTimeout(() => {
        freshTimers.current.delete(timer);
        setFreshIds((cur) => {
          const next = new Set(cur);
          for (const id of ids) next.delete(id);
          return next;
        });
      }, FRESH_MS);
      freshTimers.current.add(timer);
    }
  }, []);

  const mesh = useMesh(enqueue);
  const graph = useMemo(() => buildGraph(mesh.topology, mesh.peers), [mesh.topology, mesh.peers]);
  const peerTools = useMemo(() => mesh.peers.map((p) => p.generatedToolName), [mesh.peers]);
  const healthSpec = useMemo(
    () => buildMeshHealthSpec(mesh.topology, mesh.peers, mesh.envelopes, mesh.storageBackend),
    [mesh.topology, mesh.peers, mesh.envelopes, mesh.storageBackend],
  );

  const counts = useMemo(() => {
    const map = new Map<ProtocolKind, number>();
    for (const e of mesh.envelopes) map.set(e.protocol, (map.get(e.protocol) ?? 0) + 1);
    return map;
  }, [mesh.envelopes]);

  const selectedEnvelope =
    mesh.envelopes.find((e) => e.envelopeId === selectedEnvelopeId) ?? mesh.envelopes[0];

  const gateState: GateState =
    governance === "held" || mesh.envelopes.some((e) => e.status === "awaiting_approval") ? "held" : governance;

  const onPulseDone = useCallback((key: string) => {
    setPulses((cur) => cur.filter((p) => p.key !== key));
  }, []);

  const focusChat = useCallback(() => {
    scrollToId("hub-chat");
    setFocusSignal((n) => n + 1);
  }, []);

  const showConnect = useCallback((tab: ConnectTab) => {
    setConnectTab(tab);
    scrollToId("connect-deck");
  }, []);

  const { peers, registerPeer, refresh } = mesh;
  const inspectPeer = useCallback(
    (slug: string) => {
      setRegistryOpen(true);
      requestAnimationFrame(() => scrollToId("peer-registry"));
      if (peers.some((p) => p.slug === slug)) {
        setExpandedSlug(slug);
        return;
      }
      const preset = PRESETS.find((p) => p.slug === slug);
      if (preset) {
        void registerPeer({ url: preset.path, slug: preset.slug, name: preset.name }).then((result) => {
          if (result.ok) setExpandedSlug(preset.slug);
        });
      }
    },
    [peers, registerPeer],
  );

  const inspectEnvelope = useCallback((envelopeId: string) => {
    setSelectedEnvelopeId(envelopeId);
    scrollToId("envelope-inspector");
  }, []);

  const replayEdge = useCallback(
    (edgeId: string) => {
      const edge = graph.edges.find((e) => e.id === edgeId);
      if (!edge) return;
      const latest = envelopesOnEdge(graph, edgeId, mesh.envelopes)[0];
      // No traffic on this trace yet: animate a stand-in hop between its two ends.
      const envelope: ProtocolEnvelope = latest ?? {
        envelopeId: `replay:${edgeId}`,
        timestamp: new Date().toISOString(),
        protocol: edge.protocol,
        source: edge.from,
        target: edge.to,
        method: "replay",
        principalId: "",
        forwardedPrincipal: false,
        latencyMs: 0,
        status: "ok",
        summary: "",
      };
      enqueue([envelope], true);
      track("hop_replayed", { protocol: edge.protocol, from: "schematic" });
    },
    [graph, mesh.envelopes, enqueue],
  );

  const changeFilter = useCallback((protocol: ProtocolKind | null) => {
    setProtocolFilter(protocol);
    track("protocol_filter_changed", { protocol: protocol ?? "all" });
  }, []);

  const emptyHint =
    mesh.connection === "offline"
      ? "Waiting for the hub's envelope route."
      : "Send a quick prompt to the hub and watch hops land here.";

  return (
    <main className="studio-stage min-h-dvh">
      <div className="mx-auto flex max-w-[1440px] flex-col gap-3 p-4 max-[480px]:p-3">
        <Header
          connection={mesh.connection}
          paused={mesh.envelopesPaused}
          lastError={mesh.lastError}
          lastSyncedAt={mesh.lastSyncedAt}
          storageBackend={mesh.storageBackend}
          peerCount={mesh.peers.length}
          envelopeCount={mesh.envelopes.length}
          onRefresh={() => void refresh()}
          onConnect={() => setDrawerOpen(true)}
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <ProtocolFilter value={protocolFilter} onChange={changeFilter} total={mesh.envelopes.length} counts={counts} />
          <button
            type="button"
            aria-pressed={mesh.envelopesPaused}
            onClick={() => mesh.setEnvelopesPaused(!mesh.envelopesPaused)}
            className={cn(studioButton, "max-[480px]:w-full", mesh.envelopesPaused && "border-warn text-warn")}
          >
            {mesh.envelopesPaused ? <Play /> : <Pause />}
            {mesh.envelopesPaused
              ? `Resume stream${mesh.heldEnvelopeCount > 0 ? ` (${mesh.heldEnvelopeCount} held)` : ""}`
              : "Pause stream"}
          </button>
        </div>

        <figure className="m-0 min-w-0 overflow-hidden rounded-lg border border-line-strong bg-panel shadow-panel" aria-labelledby="schematic-title">
          <figcaption id="schematic-title" className="sr-only">
            Schematic of the hub, its workspace agents, the clients that reach it and any partner peers outside the
            trust zone.
          </figcaption>
          {mesh.connection === "offline" ? <OfflineNotice error={mesh.lastError} onRetry={() => void refresh()} /> : null}
          <TopologyGraph
            graph={graph}
            pulses={pulses}
            onPulseDone={onPulseDone}
            protocolFilter={protocolFilter}
            selection={selection}
            onSelect={setSelection}
            gateState={gateState}
            onGate={focusGovernanceApproval}
          />
          <SelectionStrip
            graph={graph}
            selection={selection}
            envelopes={mesh.envelopes}
            origin={origin}
            gateState={gateState}
            onClear={() => setSelection(null)}
            onConnect={showConnect}
            onFocusChat={focusChat}
            onInspectPeer={inspectPeer}
            onInspectEnvelope={inspectEnvelope}
            onReplayEdge={replayEdge}
            onReviewApproval={focusGovernanceApproval}
          />
        </figure>

        <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-[minmax(0,1.08fr)_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-3">
            <Panel
              title="Envelopes"
              titleId="envelopes-title"
              aside={`${protocolFilter ? protocolMeta(protocolFilter).label : "all lanes"}, newest first`}
            >
              <EnvelopeTable
                envelopes={mesh.envelopes}
                filter={protocolFilter}
                selectedId={selectedEnvelope?.envelopeId ?? null}
                onSelect={setSelectedEnvelopeId}
                freshIds={freshIds}
                emptyHint={emptyHint}
              />
            </Panel>

            <Panel
              id="envelope-inspector"
              title="Envelope inspector"
              titleId="inspector-title"
              aside={selectedEnvelope?.envelopeId}
              className="scroll-mt-4"
              bodyClassName="px-3 py-2.5"
            >
              <EnvelopeInspector
                envelope={selectedEnvelope}
                onReplay={(e) => enqueue([e], true)}
                onReviewApproval={focusGovernanceApproval}
              />
            </Panel>

            <Panel
              id="connect-deck"
              title="Connect a client"
              titleId="connect-title"
              aside="same hub, three front doors"
              className="scroll-mt-4"
              bodyClassName="px-3 py-2.5"
            >
              <ConnectDeck
                tab={connectTab}
                origin={origin}
                onTab={setConnectTab}
                onOpenDrawer={() => setDrawerOpen(true)}
              />
            </Panel>

            <div id="peer-registry" className="scroll-mt-4">
              <PeerRegistry
                open={registryOpen}
                onOpenChange={setRegistryOpen}
                peers={mesh.peers}
                presets={PRESETS}
                expandedSlug={expandedSlug}
                onExpand={setExpandedSlug}
                registerPeer={mesh.registerPeer}
                removePeer={mesh.removePeer}
              />
            </div>
          </div>

          <div className="flex min-w-0 flex-col gap-3">
            <HubChat
              key={initialSessionId ?? "new"}
              initialSessionId={initialSessionId}
              focusSignal={focusSignal}
              peerTools={peerTools}
              onTurnSettled={() => void refresh()}
              onGovernanceChange={setGovernance}
            />

            <Panel title="Mesh governance" titleId="governance-health-title" aside="json-render, live" bodyClassName="p-3">
              <GenUiRenderer spec={healthSpec} />
            </Panel>
          </div>
        </div>
      </div>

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
    </main>
  );
}

const CONNECTION_TONE: Record<MeshConnection, { label: string; tone: string }> = {
  connecting: { label: "Connecting", tone: "text-ink-2" },
  live: { label: "Mesh live", tone: "text-ok" },
  degraded: { label: "Degraded", tone: "text-warn" },
  offline: { label: "Hub offline", tone: "text-bad" },
};

function FinishToggle() {
  const [finish, setFinish] = useState<Finish>("blueprint");
  useEffect(() => {
    // The <head> boot script already applied a saved finish; mirror it into state.
    const stored = readStoredFinish();
    if (stored && stored !== currentFinish()) applyFinish(stored, false);
    setFinish(currentFinish());
  }, []);

  const choose = (next: Finish) => {
    applyFinish(next);
    setFinish(next);
    track("finish_changed", { finish: next });
  };

  const options: readonly { id: Finish; label: string; icon: ReactNode }[] = [
    { id: "blueprint", label: "Blueprint", icon: <LayoutGrid /> },
    { id: "daylight", label: "Daylight", icon: <Sun /> },
  ];
  return (
    <div
      role="group"
      aria-label="Finish"
      className="inline-flex gap-0.5 rounded-lg border border-line-strong bg-deck p-0.5 max-[480px]:w-full"
    >
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={finish === o.id}
          onClick={() => choose(o.id)}
          className="inline-flex min-h-[30px] cursor-pointer items-center justify-center gap-1.5 rounded-md px-2.5 py-1 text-[13px] font-medium text-ink-2 transition-colors hover:text-ink aria-pressed:bg-raise aria-pressed:text-ink aria-pressed:shadow-[inset_0_0_0_1px_var(--line-2)] max-[480px]:flex-1 [&_svg]:size-3.5"
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Logo() {
  return (
    <svg viewBox="0 0 30 30" className="size-[30px] shrink-0" aria-hidden>
      <rect x="1" y="1" width="28" height="28" rx="6" fill="var(--panel)" stroke="var(--line-2)" />
      <path d="M8 8l5 5M8 22l5-5M22 8l-5 5M22 22l-5-5" stroke="var(--ink-3)" strokeWidth="1.2" />
      <circle cx="15" cy="15" r="3.4" fill="var(--ink)" />
      <circle cx="7.5" cy="7.5" r="2" fill="var(--acp)" />
      <circle cx="7.5" cy="22.5" r="2" fill="var(--mcp)" />
      <circle cx="22.5" cy="7.5" r="2" fill="var(--a2a)" />
      <circle cx="22.5" cy="22.5" r="2" fill="var(--remote)" />
    </svg>
  );
}

function Header({
  connection,
  paused,
  lastError,
  lastSyncedAt,
  storageBackend,
  peerCount,
  envelopeCount,
  onRefresh,
  onConnect,
}: {
  readonly connection: MeshConnection;
  readonly paused: boolean;
  readonly lastError: string | null;
  readonly lastSyncedAt: number | null;
  readonly storageBackend: string | null;
  readonly peerCount: number;
  readonly envelopeCount: number;
  readonly onRefresh: () => void;
  readonly onConnect: () => void;
}) {
  const tone = paused && connection === "live" ? { label: "Stream paused", tone: "text-warn" } : CONNECTION_TONE[connection];
  const [spinning, setSpinning] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, []);

  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
      <div className="flex min-w-0 flex-[1_1_260px] items-center gap-2.5">
        <Logo />
        <div className="min-w-0">
          <h1 className="text-[19px] leading-tight font-semibold tracking-[-0.01em]">Protocol Mesh Studio</h1>
          <div aria-live="polite" className="mt-0.5 flex flex-wrap gap-x-3 gap-y-1 text-[12.5px] text-ink-2">
            <span className={cn("inline-flex items-center gap-1.5", tone.tone)} title={lastError ?? undefined}>
              <span className="size-[7px] rounded-full bg-current" />
              {tone.label}
            </span>
            <span>
              {peerCount} {peerCount === 1 ? "peer" : "peers"}, {envelopeCount} {envelopeCount === 1 ? "envelope" : "envelopes"}
            </span>
            {storageBackend ? (
              <span title="Where the hub persists peers and envelopes">
                {storageBackend === "vercel-blob" ? "Vercel Blob store" : "Local store"}
              </span>
            ) : null}
            {lastSyncedAt ? (
              <span className="text-ink-3">synced {relativeTime(new Date(lastSyncedAt).toISOString(), Date.now())}</span>
            ) : null}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 max-[480px]:w-full">
        <FinishToggle />
        <IconButton
          label="Refresh mesh"
          onClick={() => {
            setSpinning(true);
            onRefresh();
            setTimeout(() => setSpinning(false), 700);
          }}
        >
          <RefreshCw className={cn("size-3.5", spinning && "animate-spin")} />
        </IconButton>
        <Button type="button" onClick={onConnect} className="h-8 rounded-[7px] text-[13px]">
          <Plug /> Connect clients
        </Button>
      </div>
    </header>
  );
}

function OfflineNotice({ error, onRetry }: { readonly error: string | null; readonly onRetry: () => void }) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2 text-[13px]">
      <p className="min-w-0 flex-1 text-ink-2">
        <span className="font-semibold text-bad">The hub&apos;s mesh routes are not answering.</span> Start the app with{" "}
        <code className="font-mono text-[12px] text-ink">pnpm dev</code> so withEve mounts{" "}
        <code className="font-mono text-[12px]">{BRIDGE_ROUTES.hubMeshTopology}</code>. Showing the expected workspace
        shape meanwhile.
        {error ? <span className="block truncate font-mono text-[12px] text-bad">{error}</span> : null}
      </p>
      <button type="button" onClick={onRetry} className={cn(studioButton, "min-h-7 px-2.5 text-[12.5px]")}>
        <RefreshCw /> Retry now
      </button>
    </div>
  );
}
