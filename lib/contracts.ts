export const BRIDGE_ROUTES = {
  hubMeshPeers: "/eve/hub/v1/mesh/peers",
  hubMeshTopology: "/eve/hub/v1/mesh/topology",
  hubMeshEnvelopes: "/eve/hub/v1/mesh/envelopes",
  hubA2A: "/eve/hub/v1/a2a",
  hubMcp: "/eve/hub/v1/mcp",
  analystA2A: "/eve/analyst/v1/a2a",
  verifierA2A: "/eve/verifier/v1/a2a",
} as const;

export type ProtocolKind = "web" | "a2a" | "mcp" | "acp" | "remote-eve";

export interface A2AAgentSkill {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly tags?: readonly string[];
}

export interface A2AAgentCard {
  readonly name: string;
  readonly description?: string;
  readonly url: string;
  readonly version?: string;
  readonly skills: readonly A2AAgentSkill[];
  readonly capabilities?: Record<string, unknown>;
}

export interface RegisteredPeer {
  readonly slug: string;
  readonly name: string;
  readonly cardUrl: string;
  readonly rpcUrl: string;
  readonly protocol: "a2a" | "remote-eve";
  readonly status: "online" | "unreachable" | "local-built-in";
  readonly card: A2AAgentCard;
  readonly generatedToolName: string;
  readonly registeredAt: string;
  readonly lastProbedAt: string;
}

export interface ProtocolEnvelope {
  readonly envelopeId: string;
  readonly timestamp: string;
  readonly protocol: ProtocolKind;
  readonly source: string;
  readonly target: string;
  readonly method: string;
  readonly principalId: string;
  readonly forwardedPrincipal: boolean;
  readonly latencyMs: number;
  readonly status: "ok" | "awaiting_approval" | "error";
  readonly summary: string;
  readonly payloadPreview?: Record<string, unknown>;
  readonly isSample?: boolean;
}

export interface TopologyNode {
  readonly id: string;
  readonly label: string;
  readonly kind: "client" | "hub" | "workspace-agent" | "external-a2a";
  readonly protocols: readonly ProtocolKind[];
  readonly status: "online" | "unreachable" | "local-built-in";
}

export interface TopologyEdge {
  readonly from: string;
  readonly to: string;
  readonly protocol: ProtocolKind;
  readonly label: string;
  readonly active: boolean;
}

export interface MeshTopology {
  readonly storageBackend: "vercel-blob" | "local";
  readonly updatedAt: string;
  readonly nodes: readonly TopologyNode[];
  readonly edges: readonly TopologyEdge[];
  readonly peers: readonly RegisteredPeer[];
}

export interface RegisterPeerRequest {
  readonly slug?: string;
  readonly url: string;
  readonly name?: string;
}

export interface PeersResponse {
  readonly storageBackend: "vercel-blob" | "local";
  readonly peers: readonly RegisteredPeer[];
}

export interface EnvelopesResponse {
  readonly storageBackend: "vercel-blob" | "local";
  readonly envelopes: readonly ProtocolEnvelope[];
}
