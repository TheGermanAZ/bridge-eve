"use client";

import { useMutation, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { track } from "@vercel/analytics";
import { Effect, Option, Schema } from "effect";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  BRIDGE_ROUTES,
  EnvelopesResponseSchema,
  MeshTopologySchema,
  PeersResponseSchema,
  RegisterPeerResponseSchema,
  type MeshTopology,
  type PeersResponse,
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
  /** On success, `peer` is the hub's stored record (slug and tool come from the Agent Card) when it decoded. */
  readonly registerPeer: (request: RegisterPeerRequest) => Promise<{ ok: true; peer?: RegisteredPeer } | { ok: false; error: string }>;
  readonly removePeer: (slug: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  readonly envelopesPaused: boolean;
  readonly setEnvelopesPaused: (paused: boolean) => void;
  /** Envelopes that arrived while the stream was paused; they land (and pulse) on resume. */
  readonly heldEnvelopeCount: number;
}

const POLL_MS = 3000;
const NO_PEERS: readonly RegisteredPeer[] = [];

export const MESH_KEYS = {
  all: ["mesh"],
  topology: ["mesh", "topology"],
  peers: ["mesh", "peers"],
  envelopes: ["mesh", "envelopes"],
} as const satisfies Record<string, QueryKey>;

/**
 * GETs a mesh route and decodes the body with the route's Effect `Schema` (the same one the hub
 * uses), so a malformed or version-skewed payload surfaces as a readable error instead of a
 * broken render. TanStack Query passes `signal`, so an unmounted or superseded poll aborts.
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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const decodeRegisterResponse = Schema.decodeUnknownOption(RegisterPeerResponseSchema);

/**
 * Polls the hub's mesh routes (topology, peers, envelopes) through TanStack Query and reports
 * envelopes it has not seen before to `onNewEnvelopes`, oldest first, so the graph can animate
 * hops in arrival order. The first successful load only seeds the seen-set; history does not
 * replay as a burst of hops.
 */
export function useMesh(onNewEnvelopes: (envelopes: readonly ProtocolEnvelope[]) => void): MeshState & MeshActions {
  const queryClient = useQueryClient();
  const [envelopesPaused, setPaused] = useState(false);
  // While paused the table shows this frozen list; polling continues so the held count stays live.
  const [pausedSnapshot, setPausedSnapshot] = useState<readonly ProtocolEnvelope[] | null>(null);

  const topologyQuery = useQuery({
    queryKey: MESH_KEYS.topology,
    queryFn: ({ signal }) => getJson(BRIDGE_ROUTES.hubMeshTopology, MeshTopologySchema, signal),
    refetchInterval: POLL_MS,
  });
  const peersQuery = useQuery({
    queryKey: MESH_KEYS.peers,
    queryFn: ({ signal }) => getJson(BRIDGE_ROUTES.hubMeshPeers, PeersResponseSchema, signal),
    refetchInterval: POLL_MS,
  });
  const envelopesQuery = useQuery({
    queryKey: MESH_KEYS.envelopes,
    queryFn: ({ signal }) => getJson(BRIDGE_ROUTES.hubMeshEnvelopes, EnvelopesResponseSchema, signal),
    refetchInterval: POLL_MS,
  });

  // Arrival-order hop pulses. Structural sharing keeps `data` referentially stable when a poll
  // returns the same list, so this only runs when the envelope list actually changed. While the
  // stream is paused nothing is marked seen, so resuming releases the held hops in order.
  const seen = useRef<Set<string> | null>(null);
  const listener = useRef(onNewEnvelopes);
  useEffect(() => {
    listener.current = onNewEnvelopes;
  });
  const envelopeData = envelopesQuery.data;
  useEffect(() => {
    if (!envelopeData) return;
    const list = envelopeData.envelopes ?? [];
    if (seen.current === null) {
      seen.current = new Set(list.map((e) => e.envelopeId));
      return;
    }
    if (envelopesPaused) return;
    const known = seen.current;
    const fresh = list.filter((e) => !known.has(e.envelopeId)).sort((a, b) => -byNewest(a, b));
    for (const e of fresh) known.add(e.envelopeId);
    if (fresh.length > 0) listener.current(fresh);
  }, [envelopeData, envelopesPaused]);

  const liveEnvelopes = useMemo(() => [...(envelopeData?.envelopes ?? [])].sort(byNewest), [envelopeData]);
  const liveRef = useRef(liveEnvelopes);
  useEffect(() => {
    liveRef.current = liveEnvelopes;
  });
  const envelopes = pausedSnapshot ?? liveEnvelopes;
  const heldEnvelopeCount = useMemo(() => {
    if (!pausedSnapshot) return 0;
    const shown = new Set(pausedSnapshot.map((e) => e.envelopeId));
    return liveEnvelopes.filter((e) => !shown.has(e.envelopeId)).length;
  }, [pausedSnapshot, liveEnvelopes]);

  const setEnvelopesPaused = useCallback((paused: boolean) => {
    setPaused(paused);
    setPausedSnapshot(paused ? liveRef.current : null);
    track("envelope_stream_toggled", { paused });
  }, []);

  const topology = topologyQuery.data ?? null;
  const peers = peersQuery.data?.peers ?? topology?.peers ?? NO_PEERS;
  const storageBackend =
    peersQuery.data?.storageBackend || topology?.storageBackend || envelopeData?.storageBackend || null;

  const tracked = [topologyQuery, peersQuery, envelopesQuery];
  const failures = tracked.filter((q) => q.isError);
  const okCount = tracked.filter((q) => q.data !== undefined && !q.isError).length;
  const anySettled = tracked.some((q) => q.data !== undefined || q.isError);
  const connection: MeshConnection = !anySettled
    ? "connecting"
    : failures.length === 0
      ? "live"
      : okCount > 0
        ? "degraded"
        : "offline";
  const lastError = failures.length > 0 ? messageOf(failures[0]!.error) : null;
  const syncedAt = Math.max(topologyQuery.dataUpdatedAt, peersQuery.dataUpdatedAt, envelopesQuery.dataUpdatedAt);

  const refresh = useCallback(() => queryClient.invalidateQueries({ queryKey: MESH_KEYS.all }), [queryClient]);

  const registerMutation = useMutation({
    mutationFn: async (request: RegisterPeerRequest) => {
      const response = await fetch(BRIDGE_ROUTES.hubMeshPeers, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(request),
      });
      if (!response.ok) throw new Error(await describeFailure(response));
      return decodeRegisterResponse(await response.json().catch(() => null));
    },
    onSuccess: (decoded, request) => {
      if (Option.isSome(decoded)) {
        const { peer, probed } = decoded.value;
        // Show the peer before the refetch lands, replacing any older entry for the slug.
        queryClient.setQueryData<PeersResponse>(MESH_KEYS.peers, (old) =>
          old ? { ...old, peers: [...old.peers.filter((p) => p.slug !== peer.slug), peer] } : old,
        );
        track("peer_registered", { slug: peer.slug, protocol: peer.protocol, status: peer.status, probed });
      } else {
        track("peer_registered", { slug: request.slug ?? null, probed: false });
      }
      return queryClient.invalidateQueries({ queryKey: MESH_KEYS.all });
    },
  });

  const removeMutation = useMutation({
    mutationFn: async (slug: string) => {
      const response = await fetch(`${BRIDGE_ROUTES.hubMeshPeers}?slug=${encodeURIComponent(slug)}`, {
        method: "DELETE",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ slug }),
      });
      if (!response.ok) throw new Error(await describeFailure(response));
    },
    // Optimistically drop the peer so the graph reacts before the next poll; roll back on failure.
    onMutate: async (slug) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: MESH_KEYS.peers }),
        queryClient.cancelQueries({ queryKey: MESH_KEYS.topology }),
      ]);
      const previousPeers = queryClient.getQueryData<PeersResponse>(MESH_KEYS.peers);
      const previousTopology = queryClient.getQueryData<MeshTopology>(MESH_KEYS.topology);
      queryClient.setQueryData<PeersResponse>(MESH_KEYS.peers, (old) =>
        old ? { ...old, peers: old.peers.filter((p) => p.slug !== slug) } : old,
      );
      queryClient.setQueryData<MeshTopology>(MESH_KEYS.topology, (old) =>
        old ? { ...old, peers: old.peers.filter((p) => p.slug !== slug) } : old,
      );
      return { previousPeers, previousTopology };
    },
    onError: (_error, _slug, context) => {
      if (context?.previousPeers) queryClient.setQueryData(MESH_KEYS.peers, context.previousPeers);
      if (context?.previousTopology) queryClient.setQueryData(MESH_KEYS.topology, context.previousTopology);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: MESH_KEYS.all }),
  });

  const { mutateAsync: register } = registerMutation;
  const { mutateAsync: remove } = removeMutation;

  const registerPeer = useCallback(
    (request: RegisterPeerRequest) =>
      register(request).then(
        (decoded) => ({ ok: true as const, ...(Option.isSome(decoded) && { peer: decoded.value.peer }) }),
        (error: unknown) => ({ ok: false as const, error: messageOf(error) }),
      ),
    [register],
  );

  const removePeer = useCallback(
    (slug: string) =>
      remove(slug).then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error: messageOf(error) }),
      ),
    [remove],
  );

  return {
    topology,
    peers,
    envelopes,
    storageBackend,
    connection,
    lastError,
    lastSyncedAt: syncedAt > 0 ? syncedAt : null,
    refresh,
    registerPeer,
    removePeer,
    envelopesPaused,
    setEnvelopesPaused,
    heldEnvelopeCount,
  };
}
