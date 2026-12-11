import { Effect, Option, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { DELETE, GET, POST, defineChannel } from "eve/channels";
import { localDev, routeAuth, vercelOidc } from "eve/channels/auth";
import {
  agentCardCandidates,
  buildDynamicToolName,
  normalizeAgentCardEffect,
  slugifyPeerName,
} from "../../../../lib/a2a-helpers";
import {
  RegisterPeerRequestSchema,
  RemovePeerRequestSchema,
  type EnvelopesResponse,
  type MeshTopology,
  type PeersResponse,
  type RegisterPeerResponse,
  type RegisteredPeer,
  type RemovePeerResponse,
} from "../../../../lib/contracts";
import { BUILT_IN_PEER_SLUGS, meshStore, newEnvelope, seedPeers } from "../../../../lib/mesh-store";
import { anthropicModelId, modelBackend } from "../../../../lib/models";
import { demoAuth } from "../lib/demo-auth";

/**
 * Mesh registry API. Routes are declared under `/eve/v1/mesh/*`; eve serves them at
 * `/eve/hub/v1/mesh/*` under the hub's workspace mount (see `BRIDGE_ROUTES`).
 *
 * Reads are public: they expose peer cards and hop metadata, never credentials or message bodies.
 * Writes run the same auth walk as the hub's eve channel.
 */
const writeAuth = [vercelOidc(), localDev(), demoAuth] as const;
const PROBE_TIMEOUT_MS = 5_000;
const RESERVED_SLUGS = new Set(["hub", "mesh", "eve"]);

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

function fail(status: number, error: string): Response {
  return json({ ok: false, error }, status);
}

/** Origin used to resolve same-origin peer paths such as `/eve/analyst/v1/a2a`. */
function publicOrigin(request: Request): string {
  return process.env.BRIDGE_PUBLIC_ORIGIN ?? new URL(request.url).origin;
}

function isLoopback(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname.endsWith(".localhost");
}

/**
 * Accepts absolute https URLs, http on loopback (or anywhere with `BRIDGE_ALLOW_INSECURE_PEERS=1`),
 * and same-origin `/eve/<agent>/…` paths. Returns the resolved URL or an error message.
 */
function validatePeerUrl(raw: unknown, origin: string): { url: URL; relative: boolean } | string {
  if (typeof raw !== "string" || raw.trim() === "") return `"url" is required.`;
  const value = raw.trim();
  const relative = value.startsWith("/") && !value.startsWith("//");
  if (relative && !/^\/eve\/[a-z0-9][a-z0-9_-]*(\/|$)/i.test(value)) {
    return `Relative peer URLs must name a workspace mount, such as /eve/analyst/v1/a2a.`;
  }
  let url: URL;
  try {
    url = new URL(value, relative ? origin : undefined);
  } catch {
    return `"${value}" is not a valid URL.`;
  }
  if (url.username || url.password) return `Peer URLs must not embed credentials.`;
  if (url.protocol === "https:") return { url, relative };
  if (url.protocol === "http:" && (relative || isLoopback(url.hostname) || process.env.BRIDGE_ALLOW_INSECURE_PEERS === "1")) {
    return { url, relative };
  }
  return `Peer URLs must use https (http is accepted only on loopback).`;
}

type ProbeResult =
  | { readonly ok: true; readonly cardUrl: string; readonly raw: unknown; readonly latencyMs: number }
  | { readonly ok: false; readonly errors: readonly string[] };

/** Fetches the first candidate card that answers 2xx JSON, through `effect/http`'s `HttpClient`. */
function probeCard(candidates: readonly string[]): Effect.Effect<ProbeResult, never, HttpClient.HttpClient> {
  return Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const errors: string[] = [];
    for (const cardUrl of candidates) {
      const started = performance.now();
      const attempt = yield* client
        .execute(HttpClientRequest.get(cardUrl).pipe(HttpClientRequest.setHeaders({ accept: "application/json", "a2a-version": "1.0" })))
        .pipe(
          Effect.flatMap((response) =>
            response.status >= 200 && response.status < 300
              ? response.json.pipe(Effect.map((raw): unknown => raw))
              : Effect.fail(new Error(`HTTP ${response.status}`)),
          ),
          Effect.timeout(PROBE_TIMEOUT_MS),
          Effect.result,
        );
      if (attempt._tag === "Success") {
        return { ok: true, cardUrl, raw: attempt.success, latencyMs: Math.round(performance.now() - started) } as const;
      }
      const error = attempt.failure;
      errors.push(`${cardUrl}: ${"_tag" in error && error._tag === "TimeoutError" ? "timed out" : error.message}`);
    }
    return { ok: false, errors } as const;
  }).pipe(Effect.withSpan("bridge.mesh.probeCard"));
}

async function readJsonBody(request: Request): Promise<unknown> {
  const text = await request.text();
  if (text.trim() === "") return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function registerPeer(request: Request): Promise<Response> {
  const body = await readJsonBody(request);
  if (!isRecord(body)) return fail(400, "Body must be a JSON object: { url, slug?, name? }.");
  const origin = publicOrigin(request);
  const target = validatePeerUrl(body.url, origin);
  if (typeof target === "string") return fail(400, target);
  const decoded = Schema.decodeUnknownOption(RegisterPeerRequestSchema)(body);
  if (Option.isNone(decoded)) return fail(400, `"slug" and "name" must be strings when given.`);
  const input = decoded.value;

  const workspaceSlug = target.relative ? /^\/eve\/([a-z0-9][a-z0-9_-]*)/i.exec(target.url.pathname)?.[1]?.toLowerCase() : undefined;
  const builtIn = BUILT_IN_PEER_SLUGS.find((slug) => slug === workspaceSlug);
  const store = meshStore();

  // A same-origin workspace specialist is reached as a subagent, not over A2A. Its card can't be
  // probed reliably either: the well-known path is per origin, so it would return whichever agent
  // serves the root. Restore the built-in record.
  if (builtIn !== undefined) {
    const restored = seedPeers().find((peer) => peer.slug === builtIn)!;
    const saved = await store.upsertPeer(restored);
    return json({ ok: true, storageBackend: store.backend(), peer: saved, probed: false } satisfies RegisterPeerResponse, 201);
  }

  // For other same-origin mounts, only the mount's own card names the right agent.
  const candidates = agentCardCandidates(target.url).filter(
    (candidate) => !target.relative || new URL(candidate).pathname.startsWith("/eve/"),
  );

  const program = Effect.gen(function* () {
    const probe = yield* probeCard(candidates);
    if (!probe.ok) {
      return fail(502, `Could not fetch an A2A Agent Card. Tried: ${probe.errors.join("; ") || "no candidate URLs"}`);
    }
    const fallbackRpc = target.url.pathname.endsWith(".json") ? "" : target.url.toString();
    const card = yield* normalizeAgentCardEffect(probe.raw, fallbackRpc);

    const requested = input.slug !== undefined && input.slug.trim() !== "" ? input.slug : undefined;
    const name = input.name !== undefined && input.name.trim() !== "" ? input.name.trim() : card.name;
    const slug = slugifyPeerName(requested ?? name);
    if (RESERVED_SLUGS.has(slug)) return fail(409, `"${slug}" is reserved; pass another slug.`);
    if ((BUILT_IN_PEER_SLUGS as readonly string[]).includes(slug)) {
      return fail(409, `"${slug}" names a workspace specialist; pass another slug.`);
    }

    const now = new Date().toISOString();
    const peer: RegisteredPeer = {
      slug,
      name,
      cardUrl: probe.cardUrl,
      rpcUrl: card.url,
      protocol: "a2a",
      status: "online",
      card,
      generatedToolName: buildDynamicToolName(slug),
      registeredAt: now,
      lastProbedAt: now,
    };
    const saved = yield* Effect.promise(() => store.upsertPeer(peer));
    yield* Effect.promise(() =>
      store.appendEnvelope(
        newEnvelope({
          protocol: "a2a",
          source: "hub",
          target: slug,
          method: "GET /.well-known/agent-card.json",
          principalId: "mesh-registry",
          forwardedPrincipal: false,
          latencyMs: probe.latencyMs,
          status: "ok",
          summary: `Registered ${name} with ${card.skills.length} advertised skill(s).`,
          payloadPreview: { cardUrl: probe.cardUrl, rpcUrl: card.url, tool: saved.generatedToolName },
        }),
      ),
    );
    return json({ ok: true, storageBackend: store.backend(), peer: saved, probed: true } satisfies RegisterPeerResponse, 201);
  }).pipe(
    Effect.catchTag("AgentCardDecodeError", (error) => Effect.succeed(fail(422, error.message))),
    Effect.provide(FetchHttpClient.layer),
    Effect.withSpan("bridge.mesh.registerPeer"),
  );
  return Effect.runPromise(program);
}

async function removePeer(request: Request): Promise<Response> {
  const fromQuery = new URL(request.url).searchParams.get("slug");
  const body = fromQuery ? undefined : Schema.decodeUnknownOption(RemovePeerRequestSchema)(await readJsonBody(request));
  const slug = fromQuery ?? (body !== undefined ? Option.getOrUndefined(body)?.slug : undefined);
  if (!slug) return fail(400, `Pass the peer's slug as ?slug= or a JSON body { "slug": "…" }.`);
  const store = meshStore();
  const removed = await store.removePeer(slug);
  return removed
    ? json({ ok: true, storageBackend: store.backend(), slug } satisfies RemovePeerResponse)
    : fail(404, `No peer is registered as "${slug}".`);
}

/** Runs the write auth walk; returns a 401/403 Response to send, or undefined to continue. */
async function authorizeWrite(request: Request): Promise<Response | undefined> {
  const result = await routeAuth(request, writeAuth);
  return result instanceof Response ? result : undefined;
}

/** Tells the studio which model the hub runs on, for the hub node's label. */
function hubModelFields(): Pick<MeshTopology, "hubModel" | "hubModelId"> {
  switch (modelBackend()) {
    case "offline-demo":
      return { hubModel: "offline-demo" };
    case "anthropic":
      return { hubModel: "anthropic", hubModelId: anthropicModelId("hub") };
    case "gateway":
      return {};
  }
}

export default defineChannel({
  routes: [
    GET("/eve/v1/mesh/peers", async () => {
      const store = meshStore();
      const body: PeersResponse = { storageBackend: store.backend(), peers: await store.listPeers() };
      return json(body);
    }),
    POST("/eve/v1/mesh/peers", async (request) => (await authorizeWrite(request)) ?? registerPeer(request)),
    DELETE("/eve/v1/mesh/peers", async (request) => (await authorizeWrite(request)) ?? removePeer(request)),
    GET("/eve/v1/mesh/topology", async () => {
      const topology = await meshStore().getTopology();
      return json({ ...topology, ...hubModelFields() });
    }),
    GET("/eve/v1/mesh/envelopes", async (request) => {
      const limitParam = Number(new URL(request.url).searchParams.get("limit") ?? "50");
      const store = meshStore();
      const body: EnvelopesResponse = {
        storageBackend: store.backend(),
        envelopes: await store.listEnvelopes(Number.isFinite(limitParam) ? limitParam : 50),
      };
      return json(body);
    }),
  ],
});
