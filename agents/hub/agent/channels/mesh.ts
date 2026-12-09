import { DELETE, GET, POST, defineChannel } from "eve/channels";
import { localDev, routeAuth, vercelOidc } from "eve/channels/auth";
import {
  AgentCardError,
  agentCardCandidates,
  buildDynamicToolName,
  parseAgentCard,
  slugifyPeerName,
} from "../../../../lib/a2a-helpers";
import type {
  EnvelopesResponse,
  PeersResponse,
  RegisterPeerRequest,
  RegisteredPeer,
} from "../../../../lib/contracts";
import { BUILT_IN_PEER_SLUGS, meshStore, newEnvelope, seedPeers } from "../../../../lib/mesh-store";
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

async function probeCard(candidates: readonly string[]): Promise<
  { ok: true; cardUrl: string; raw: unknown; latencyMs: number } | { ok: false; errors: string[] }
> {
  const errors: string[] = [];
  for (const cardUrl of candidates) {
    const started = performance.now();
    try {
      const response = await fetch(cardUrl, {
        headers: { accept: "application/json", "a2a-version": "1.0" },
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      if (!response.ok) {
        errors.push(`${cardUrl}: HTTP ${response.status}`);
        continue;
      }
      const raw: unknown = await response.json();
      return { ok: true, cardUrl, raw, latencyMs: Math.round(performance.now() - started) };
    } catch (error) {
      errors.push(`${cardUrl}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { ok: false, errors };
}

async function readJsonBody(request: Request): Promise<Record<string, unknown> | undefined> {
  const text = await request.text();
  if (text.trim() === "") return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

async function registerPeer(request: Request): Promise<Response> {
  const body = await readJsonBody(request);
  if (body === undefined) return fail(400, "Body must be a JSON object: { url, slug?, name? }.");
  const input = body as Partial<RegisterPeerRequest>;
  const origin = publicOrigin(request);
  const target = validatePeerUrl(input.url, origin);
  if (typeof target === "string") return fail(400, target);

  const workspaceSlug = target.relative ? /^\/eve\/([a-z0-9][a-z0-9_-]*)/i.exec(target.url.pathname)?.[1]?.toLowerCase() : undefined;
  const builtIn = BUILT_IN_PEER_SLUGS.find((slug) => slug === workspaceSlug);
  const store = meshStore();

  // A same-origin workspace specialist is reached as a subagent, not over A2A. Its card can't be
  // probed reliably either: the well-known path is per origin, so it would return whichever agent
  // serves the root. Restore the built-in record.
  if (builtIn !== undefined) {
    const restored = seedPeers().find((peer) => peer.slug === builtIn)!;
    const saved = await store.upsertPeer(restored);
    return json({ ok: true, storageBackend: store.backend(), peer: saved, probed: false }, 201);
  }

  // For other same-origin mounts, only the mount's own card names the right agent.
  const candidates = agentCardCandidates(target.url).filter(
    (candidate) => !target.relative || new URL(candidate).pathname.startsWith("/eve/"),
  );
  const probe = await probeCard(candidates);
  if (!probe.ok) {
    return fail(502, `Could not fetch an A2A Agent Card. Tried: ${probe.errors.join("; ") || "no candidate URLs"}`);
  }

  let card;
  try {
    const fallbackRpc = target.url.pathname.endsWith(".json") ? "" : target.url.toString();
    card = parseAgentCard(probe.raw, fallbackRpc);
  } catch (error) {
    if (error instanceof AgentCardError) return fail(422, error.message);
    throw error;
  }

  const requested = typeof input.slug === "string" && input.slug.trim() !== "" ? input.slug : undefined;
  const name = typeof input.name === "string" && input.name.trim() !== "" ? input.name.trim() : card.name;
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
  const saved = await store.upsertPeer(peer);
  await store.appendEnvelope(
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
  );
  return json({ ok: true, storageBackend: store.backend(), peer: saved, probed: true }, 201);
}

async function removePeer(request: Request): Promise<Response> {
  const fromQuery = new URL(request.url).searchParams.get("slug");
  const body = fromQuery ? {} : await readJsonBody(request);
  const slug = fromQuery ?? (typeof body?.slug === "string" ? body.slug : undefined);
  if (!slug) return fail(400, `Pass the peer's slug as ?slug= or a JSON body { "slug": "…" }.`);
  const store = meshStore();
  const removed = await store.removePeer(slug);
  return removed
    ? json({ ok: true, storageBackend: store.backend(), slug })
    : fail(404, `No peer is registered as "${slug}".`);
}

/** Runs the write auth walk; returns a 401/403 Response to send, or undefined to continue. */
async function authorizeWrite(request: Request): Promise<Response | undefined> {
  const result = await routeAuth(request, writeAuth);
  return result instanceof Response ? result : undefined;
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
    GET("/eve/v1/mesh/topology", async () => json(await meshStore().getTopology())),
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
