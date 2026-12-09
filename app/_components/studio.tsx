"use client";

import { Activity, Bot, Pause, Play, Plug, Radar, RefreshCw, ShieldCheck, Workflow } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { BRIDGE_ROUTES, type ProtocolEnvelope, type ProtocolKind } from "@/lib/contracts";

import { mountAgentBridge } from "../_lib/agent-bridge";
import { buildMeshHealthSpec } from "../_lib/gen-ui";
import { ConnectDrawer, type ConnectTab } from "./connect-drawer";
import { EnvelopeStream } from "./envelope-stream";
import { GenUiRenderer } from "./gen-ui-renderer";
import { HubChat } from "./hub-chat";
import { buildGraph } from "./mesh-graph";
import { PeerRegistry, type PeerPreset } from "./peer-registry";
import { relativeTime } from "./protocol-meta";
import { TopologyGraph, type HopPulse } from "./topology-graph";
import { IconButton, Panel } from "./ui";
import { useMesh, type MeshConnection } from "./use-mesh";

const PRESETS: readonly PeerPreset[] = [
  { slug: "analyst", name: "analyst", path: BRIDGE_ROUTES.analystA2A, blurb: "Code Mode data analysis" },
  { slug: "verifier", name: "verifier", path: BRIDGE_ROUTES.verifierA2A, blurb: "Compliance verification" },
];

const MAX_PULSES = 24;
const FRESH_MS = 4000;

export function Studio({ initialSessionId }: { readonly initialSessionId?: string }) {
  const [pulses, setPulses] = useState<readonly HopPulse[]>([]);
  const [freshIds, setFreshIds] = useState<ReadonlySet<string>>(() => new Set());
  const [protocolFilter, setProtocolFilter] = useState<ProtocolKind | null>(null);
  const [expandedSlug, setExpandedSlug] = useState<string | null>(null);
  const [connect, setConnect] = useState<{ open: boolean; tab: ConnectTab }>({ open: false, tab: "mcp" });
  const [focusSignal, setFocusSignal] = useState(0);
  const [origin, setOrigin] = useState("");
  const registryRef = useRef<HTMLDivElement>(null);
  const chatRef = useRef<HTMLDivElement>(null);

  useEffect(() => setOrigin(window.location.origin), []);
  // Lets an agent read and operate the studio's ui-sdk controls (protocol filter, connect tabs,
  // peer cards) through `snapshot` / `act` / `query`, and over WebMCP where the browser has it.
  useEffect(() => mountAgentBridge(), []);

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
      setTimeout(() => {
        setFreshIds((cur) => {
          const next = new Set(cur);
          for (const id of ids) next.delete(id);
          return next;
        });
      }, FRESH_MS);
    }
  }, []);

  const mesh = useMesh(enqueue);
  const graph = useMemo(() => buildGraph(mesh.topology, mesh.peers), [mesh.topology, mesh.peers]);
  const peerTools = useMemo(() => mesh.peers.map((p) => p.generatedToolName), [mesh.peers]);
  const healthSpec = useMemo(
    () => buildMeshHealthSpec(mesh.topology, mesh.peers, mesh.envelopes, mesh.storageBackend),
    [mesh.topology, mesh.peers, mesh.envelopes, mesh.storageBackend],
  );

  const onPulseDone = useCallback((key: string) => {
    setPulses((cur) => cur.filter((p) => p.key !== key));
  }, []);

  const openConnect = useCallback((tab: ConnectTab) => setConnect({ open: true, tab }), []);
  const closeConnect = useCallback(() => setConnect((c) => ({ ...c, open: false })), []);

  const focusChat = useCallback(() => {
    chatRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    setFocusSignal((n) => n + 1);
  }, []);

  const { peers, registerPeer, refresh } = mesh;
  const inspectPeer = useCallback(
    (slug: string) => {
      registryRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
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

  const connectClient = useCallback(
    (protocol: ProtocolKind) => {
      if (protocol === "web") focusChat();
      else openConnect(protocol === "remote-eve" ? "a2a" : protocol);
    },
    [focusChat, openConnect],
  );

  return (
    <div className="mx-auto flex min-h-dvh max-w-[1600px] flex-col gap-4 px-4 py-4 lg:px-6">
      <Header
        connection={mesh.connection}
        lastError={mesh.lastError}
        lastSyncedAt={mesh.lastSyncedAt}
        storageBackend={mesh.storageBackend}
        peerCount={mesh.peers.length}
        envelopeCount={mesh.envelopes.length}
        onRefresh={() => void refresh()}
        onConnect={() => openConnect(connect.tab)}
      />

      <div className="grid min-h-0 flex-1 gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Panel
            title="Protocol topology"
            icon={<Workflow className="size-3.5" />}
            className="h-[min(480px,62vh)] min-h-[360px]"
            actions={
              <span className="font-mono text-[10.5px] text-faint">
                {graph.nodes.length} nodes · {graph.edges.length} links
                {pulses.length > 0 ? <span className="text-p-a2a"> · {pulses.length} in flight</span> : null}
              </span>
            }
          >
            {mesh.connection === "offline" ? (
              <OfflineNotice error={mesh.lastError} onRetry={() => void refresh()} />
            ) : null}
            <TopologyGraph
              graph={graph}
              pulses={pulses}
              onPulseDone={onPulseDone}
              protocolFilter={protocolFilter}
              onToggleProtocol={(p) => setProtocolFilter((cur) => (cur === p ? null : p))}
              onInspectPeer={inspectPeer}
              onConnectClient={connectClient}
              onFocusChat={focusChat}
            />
          </Panel>

          <div className="grid gap-4 lg:grid-cols-2">
            <div ref={registryRef} className="min-w-0 scroll-mt-4">
              <Panel
                title="A2A peer registry"
                icon={<Radar className="size-3.5" />}
                className="h-[560px]"
                actions={<span className="font-mono text-[10.5px] text-faint">{mesh.peers.length} registered</span>}
              >
                <PeerRegistry
                  peers={mesh.peers}
                  presets={PRESETS}
                  expandedSlug={expandedSlug}
                  onExpand={setExpandedSlug}
                  registerPeer={mesh.registerPeer}
                  removePeer={mesh.removePeer}
                />
              </Panel>
            </div>
            <Panel
              title="Envelope stream"
              icon={<Activity className="size-3.5" />}
              className="h-[560px]"
              actions={
                <>
                  {mesh.envelopesPaused ? (
                    <span className="font-mono text-[10.5px] text-warn">paused</span>
                  ) : (
                    <span className="inline-flex items-center gap-1 font-mono text-[10.5px] text-ok">
                      <span className="size-1.5 animate-pulse rounded-full bg-ok" /> live
                    </span>
                  )}
                  <IconButton
                    label={mesh.envelopesPaused ? "Resume envelope stream" : "Pause envelope stream"}
                    onClick={() => mesh.setEnvelopesPaused(!mesh.envelopesPaused)}
                    tone={mesh.envelopesPaused ? "active" : "default"}
                  >
                    {mesh.envelopesPaused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
                  </IconButton>
                </>
              }
            >
              <EnvelopeStream
                envelopes={mesh.envelopes}
                filter={protocolFilter}
                onFilter={setProtocolFilter}
                freshIds={freshIds}
                onReplay={(e) => enqueue([e], true)}
                emptyHint={
                  mesh.connection === "offline"
                    ? "Waiting for the hub's envelope route."
                    : "No envelopes yet. Send a preset to the hub and watch the hops land here."
                }
              />
            </Panel>
          </div>

          <section aria-label="Mesh governance and protocol health" className="relative">
            <span className="pointer-events-none absolute top-4 right-4 inline-flex items-center gap-1 font-mono text-[10.5px] text-faint">
              <ShieldCheck className="size-3" /> @json-render/shadcn · live
            </span>
            <GenUiRenderer spec={healthSpec} />
          </section>
        </div>

        <div ref={chatRef} className="min-w-0 scroll-mt-4 xl:sticky xl:top-4 xl:h-[calc(100dvh-7.5rem)]">
          <Panel
            title="Hub coordinator"
            icon={<Bot className="size-3.5" />}
            className="h-[680px] xl:h-full"
            actions={<code className="font-mono text-[10.5px] text-faint">useEveAgent({"{"} agent: &quot;hub&quot; {"}"})</code>}
          >
            <HubChat
              key={initialSessionId ?? "new"}
              initialSessionId={initialSessionId}
              focusSignal={focusSignal}
              peerTools={peerTools}
              onTurnSettled={() => void refresh()}
            />
          </Panel>
        </div>
      </div>

      <ConnectDrawer
        open={connect.open}
        tab={connect.tab}
        origin={origin}
        onTab={(tab) => setConnect({ open: true, tab })}
        onClose={closeConnect}
      />
    </div>
  );
}

const CONNECTION_TONE: Record<MeshConnection, { label: string; dot: string; text: string }> = {
  connecting: { label: "connecting", dot: "bg-faint animate-pulse", text: "text-muted-foreground" },
  live: { label: "mesh live", dot: "bg-ok", text: "text-ok" },
  degraded: { label: "degraded", dot: "bg-warn", text: "text-warn" },
  offline: { label: "hub offline", dot: "bg-bad", text: "text-bad" },
};

function Header({
  connection,
  lastError,
  lastSyncedAt,
  storageBackend,
  peerCount,
  envelopeCount,
  onRefresh,
  onConnect,
}: {
  readonly connection: MeshConnection;
  readonly lastError: string | null;
  readonly lastSyncedAt: number | null;
  readonly storageBackend: string | null;
  readonly peerCount: number;
  readonly envelopeCount: number;
  readonly onRefresh: () => void;
  readonly onConnect: () => void;
}) {
  const tone = CONNECTION_TONE[connection];
  const [spinning, setSpinning] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, []);

  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div className="flex items-center gap-2.5">
        <svg viewBox="0 0 24 24" className="size-6" aria-hidden>
          <circle cx="12" cy="12" r="3.2" fill="var(--color-ink)" />
          <circle cx="4" cy="5" r="1.8" fill="var(--color-p-acp)" />
          <circle cx="4" cy="19" r="1.8" fill="var(--color-p-mcp)" />
          <circle cx="20" cy="5" r="1.8" fill="var(--color-p-a2a)" />
          <circle cx="20" cy="19" r="1.8" fill="var(--color-p-remote)" />
          <path
            d="M5.5 6 10 10.5M5.5 18 10 13.5M18.5 6 14 10.5M18.5 18 14 13.5"
            stroke="var(--color-line-strong)"
            strokeWidth="1.2"
          />
        </svg>
        <div className="leading-tight">
          <p className="font-mono text-[10.5px] tracking-wider text-faint">bridge-eve</p>
          <h1 className="text-[15px] font-semibold tracking-tight">Protocol Mesh Studio</h1>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
        <span
          title={lastError ?? undefined}
          className={`inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 font-mono ${tone.text}`}
        >
          <span className={`size-1.5 rounded-full ${tone.dot}`} />
          {tone.label}
        </span>
        {storageBackend ? (
          <span
            className="rounded-full border border-line bg-surface px-2.5 py-1 font-mono text-muted-foreground"
            title="Where the hub persists peers and envelopes"
          >
            {storageBackend === "vercel-blob" ? "▲ vercel blob" : "local store"}
          </span>
        ) : null}
        <span className="hidden font-mono text-faint sm:inline">
          {peerCount} peers · {envelopeCount} envelopes
          {lastSyncedAt ? ` · synced ${relativeTime(new Date(lastSyncedAt).toISOString(), Date.now())}` : ""}
        </span>
      </div>

      <div className="ml-auto flex items-center gap-2">
        <IconButton
          label="Refresh mesh"
          onClick={() => {
            setSpinning(true);
            onRefresh();
            setTimeout(() => setSpinning(false), 700);
          }}
        >
          <RefreshCw className={`size-3.5 ${spinning ? "animate-spin" : ""}`} />
        </IconButton>
        <Button type="button" onClick={onConnect} className="rounded-lg">
          <Plug className="size-3.5" /> Connect clients
        </Button>
      </div>
    </header>
  );
}

function OfflineNotice({ error, onRetry }: { readonly error: string | null; readonly onRetry: () => void }) {
  return (
    <div className="absolute bottom-9 left-1/2 z-20 w-[min(440px,calc(100%-24px))] -translate-x-1/2 animate-fade-in rounded-xl border border-bad/30 bg-surface/95 p-3 shadow-2xl backdrop-blur">
      <p className="text-[12.5px] font-medium text-ink">The hub's mesh routes aren't answering</p>
      <p className="mt-0.5 text-[11.5px] text-muted-foreground">
        Start the app with <code className="font-mono text-ink">pnpm dev</code> so <code className="font-mono">withEve</code>{" "}
        mounts <code className="font-mono">{BRIDGE_ROUTES.hubMeshTopology}</code>. Showing the expected workspace shape meanwhile.
      </p>
      {error ? <p className="mt-1 truncate font-mono text-[10.5px] text-bad">{error}</p> : null}
      <Button type="button" variant="outline" size="sm" onClick={onRetry} className="mt-2">
        <RefreshCw className="size-3" /> Retry now
      </Button>
    </div>
  );
}
