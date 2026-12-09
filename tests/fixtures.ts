import type { A2AAgentCard, ProtocolEnvelope, RegisteredPeer } from "../lib/contracts";

/** A spec-shaped A2A v1.0 Agent Card with a JSONRPC interface listed after a gRPC one. */
export const V1_CARD = {
  name: "Acme Research Bot",
  description: "Market research specialist",
  version: "2.1.0",
  supportedInterfaces: [
    { url: "https://acme.example.com/grpc", protocolBinding: "GRPC", protocolVersion: "1.0" },
    { url: "https://acme.example.com/eve/v1/a2a", protocolBinding: "JSONRPC", protocolVersion: "1.0" },
  ],
  capabilities: { streaming: true, pushNotifications: false },
  defaultInputModes: ["text/plain"],
  defaultOutputModes: ["text/plain", "application/json"],
  skills: [
    { id: "market-sizing", name: "Market sizing", description: "TAM/SAM/SOM estimates", tags: ["finance", "research", 7] },
    { id: "competitor-scan", name: "Competitor scan", tags: [] },
  ],
} as const;

/** An A2A 0.3-era card: endpoint in top-level `url`, no skills. */
export const LEGACY_CARD = { name: "Legacy Peer", url: "https://legacy.example.com/rpc" } as const;

export function makeCard(name: string, url: string): A2AAgentCard {
  return { name, url, version: "1.0.0", skills: [{ id: "answer", name: "Answer" }] };
}

export function makePeer(slug: string, overrides: Partial<RegisteredPeer> = {}): RegisteredPeer {
  const rpcUrl = `https://${slug}.example.com/eve/v1/a2a`;
  const now = "2026-12-08T12:00:00.000Z";
  return {
    slug,
    name: `Peer ${slug}`,
    cardUrl: `https://${slug}.example.com/.well-known/agent-card.json`,
    rpcUrl,
    protocol: "a2a",
    status: "online",
    card: makeCard(`Peer ${slug}`, rpcUrl),
    generatedToolName: `a2a_${slug.replace(/-/g, "_")}`,
    registeredAt: now,
    lastProbedAt: now,
    ...overrides,
  };
}

let envelopeCounter = 0;

export function makeEnvelope(overrides: Partial<ProtocolEnvelope> = {}): ProtocolEnvelope {
  envelopeCounter += 1;
  return {
    envelopeId: `env-test-${envelopeCounter}`,
    timestamp: new Date(Date.UTC(2026, 11, 8, 12, 0, envelopeCounter)).toISOString(),
    protocol: "a2a",
    source: "hub",
    target: "acme-research",
    method: "SendMessage",
    principalId: "user:test",
    forwardedPrincipal: true,
    latencyMs: 42,
    status: "ok",
    summary: "hub → acme-research SendMessage",
    ...overrides,
  };
}
