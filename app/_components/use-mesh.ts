"use client";

import { Effect, Schema } from "effect";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  BRIDGE_ROUTES,
  EnvelopesResponseSchema,
  MeshTopologySchema,
  PeersResponseSchema,
  type MeshTopology,
  type ProtocolEnvelope,
  type RegisteredPeer,
  type RegisterPeerRequest,
} from "@/lib/contracts";

export type MeshConnection = "connecting" | "live" | "degraded" | "offline";

export interface MeshState {
  readonly topology: MeshTopology | null;
  readonly peers: readonly RegisteredPeer[];
  readonly envelopes: readonly ProtocolEnvelope[];
  readonly storageBackend: "vercel-blob" | "local" | null;
  readonly connection: MeshConnection;
  readonly lastError: string | null;
  readonly lastSyncedAt: number | null;
}

export interface MeshActions {
  readonly refresh: () => Promise<void>;
  readonly registerPeer: (request: RegisterPeerRequest) => Promise<{ ok: true } | { ok: false; error: string }>;
  readonly removePeer: (slug: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  readonly envelopesPaused: boolean;
  readonly setEnvelopesPaused: (paused: boolean) => void;
}

const POLL_MS = 3000;

/**
 * GETs a mesh route and decodes the body with the route's Effect `Schema` (the same one the hub
 * uses), so a malformed or version-skewed payload surfaces as a readable error instead of a
 * broken render.
 */
async function getJson<S extends Schema.Codec<any, any, never, never>>(
  url: string,
  schema: S,
  signal: AbortSignal,
): Promise<S["Type"]> {
  const response = await fetch(url, {
    signal,
    cache: "no-store",
    headers: { accept: "application/json" },
  });
  if (!response.ok) throw new Error(await describeFailure(response));
  const raw: unknown = await response.json();
  return Effect.runPromise(
    Schema.decodeUnknownEffect(schema)(raw).pipe(
      Effect.mapError((error) => new Error(`Unexpected payload from ${url}: ${error.message}`)),
    ),
  );
}

async function describeFailure(response: Response): Promise<string> {
  const fallback = `${response.status} ${response.statusText || "request failed"}`.trim();
  try {
    const text = await response.text();
    if (!text) return fallback;
    try {
      const body = JSON.parse(text) as { error?: unknown; message?: unknown };
      const detail = body.error ?? body.message;
      if (typeof detail === "string") return `${response.status}: ${detail}`;
      if (detail && typeof detail === "object" && "message" in detail) {
        return `${response.status}: ${String((detail as { message: unknown }).message)}`;
      }
    } catch {
      // not JSON
    }
    return `${response.status}: ${text.slice(0, 160)}`;
  } catch {
    return fallback;
  }
}

function byNewest(a: ProtocolEnvelope, b: ProtocolEnvelope): number {
  return Date.parse(b.timestamp) - Date.parse(a.timestamp);
}

/**
 * Polls the hub's mesh routes (topology, peers, envelopes) and reports envelopes it has not seen
 * before to `onNewEnvelopes`, oldest first, so the graph can animate hops in arrival order. The
 * first successful load only seeds the seen-set; history does not replay as a burst of hops.
 */
export function useMesh(onNewEnvelopes: (envelopes: readonly ProtocolEnvelope[]) => void): MeshState & MeshActions {
  const [state, setState] = useState<MeshState>({
    topology: null,
    peers: [],
    envelopes: [],
    storageBackend: null,
    connection: "connecting",
    lastError: null,
    lastSyncedAt: null,
  });
  const [envelopesPaused, setEnvelopesPaused] = useState(false);

  const seen = useRef<Set<string> | null>(null);
  const listener = useRef(onNewEnvelopes);
  const pausedRef = useRef(envelopesPaused);
  useEffect(() => {
    listener.current = onNewEnvelopes;
    pausedRef.current = envelopesPaused;
  });
  const inflight = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    inflight.current?.abort();
    const controller = new AbortController();
    inflight.current = controller;
    const { signal } = controller;

    const [topology, peers, envelopes] = await Promise.allSettled([
      getJson(BRIDGE_ROUTES.hubMeshTopology, MeshTopologySchema, signal),
      getJson(BRIDGE_ROUTES.hubMeshPeers, PeersResponseSchema, signal),
      pausedRef.current
        ? Promise.reject(new DOMException("paused", "AbortError"))
        : getJson(BRIDGE_ROUTES.hubMeshEnvelopes, EnvelopesResponseSchema, signal),
    ]);
    if (signal.aborted) return;

    const failures = [topology, peers, envelopes]
      .filter((r): r is PromiseRejectedResult => r.status === "rejected")
      .map((r) => r.reason)
      .filter((reason) => !(reason instanceof DOMException && reason.name === "AbortError"));
    const okCount = [topology, peers, envelopes].filter((r) => r.status === "fulfilled").length;

    let fresh: ProtocolEnvelope[] = [];
    if (envelopes.status === "fulfilled") {
      const list = [...(envelopes.value.envelopes ?? [])];
      if (seen.current === null) {
        seen.current = new Set(list.map((e) => e.envelopeId));
      } else {
        fresh = list.filter((e) => !seen.current!.has(e.envelopeId)).sort((a, b) => -byNewest(a, b));
        for (const e of fresh) seen.current.add(e.envelopeId);
      }
    }

    setState((prev) => {
      const nextTopology = topology.status === "fulfilled" ? topology.value : prev.topology;
      const nextPeers =
        peers.status === "fulfilled"
          ? peers.value.peers ?? []
          : topology.status === "fulfilled"
            ? topology.value.peers ?? prev.peers
            : prev.peers;
      const nextEnvelopes =
        envelopes.status === "fulfilled" ? [...(envelopes.value.envelopes ?? [])].sort(byNewest) : prev.envelopes;
      const backend =
        (peers.status === "fulfilled" && peers.value.storageBackend) ||
        (topology.status === "fulfilled" && topology.value.storageBackend) ||
        (envelopes.status === "fulfilled" && envelopes.value.storageBackend) ||
        prev.storageBackend;
      const connection: MeshConnection =
        failures.length === 0 ? "live" : okCount > 0 ? "degraded" : "offline";
      return {
        topology: nextTopology,
        peers: nextPeers,
        envelopes: nextEnvelopes,
        storageBackend: backend,
        connection,
        lastError: failures.length > 0 ? String(failures[0] instanceof Error ? failures[0].message : failures[0]) : null,
        lastSyncedAt: okCount > 0 ? Date.now() : prev.lastSyncedAt,
      };
    });

    if (fresh.length > 0) listener.current(fresh);
  }, []);

  useEffect(() => {
    void load();
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
      inflight.current?.abort();
    };
  }, [load]);

  const registerPeer = useCallback(
    async (request: RegisterPeerRequest) => {
      try {
        const response = await fetch(BRIDGE_ROUTES.hubMeshPeers, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify(request),
        });
        if (!response.ok) return { ok: false as const, error: await describeFailure(response) };
        await load();
        return { ok: true as const };
      } catch (error) {
        return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
      }
    },
    [load],
  );

  const removePeer = useCallback(
    async (slug: string) => {
      try {
        const response = await fetch(`${BRIDGE_ROUTES.hubMeshPeers}?slug=${encodeURIComponent(slug)}`, {
          method: "DELETE",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ slug }),
        });
        if (!response.ok) return { ok: false as const, error: await describeFailure(response) };
        // Optimistically drop it so the graph reacts before the next poll.
        setState((prev) => ({ ...prev, peers: prev.peers.filter((p) => p.slug !== slug) }));
        await load();
        return { ok: true as const };
      } catch (error) {
        return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
      }
    },
    [load],
  );

  return {
    ...state,
    refresh: load,
    registerPeer,
    removePeer,
    envelopesPaused,
    setEnvelopesPaused,
  };
}
