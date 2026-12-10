import { Schema } from "effect";

/**
 * The mesh's wire contracts, shared by the hub's channel routes, agent tools, hooks, tests, and
 * the dashboard's Client Components. Each contract is an Effect `Schema` plus its inferred type,
 * so server code and the browser decode identical shapes.
 *
 * Browser-safe on purpose: this module imports only `effect`'s `Schema` and never `node:*`.
 */

export const BRIDGE_ROUTES = {
  hubMeshPeers: "/eve/hub/v1/mesh/peers",
  hubMeshTopology: "/eve/hub/v1/mesh/topology",
  hubMeshEnvelopes: "/eve/hub/v1/mesh/envelopes",
  hubA2A: "/eve/hub/v1/a2a",
  hubMcp: "/eve/hub/v1/mcp",
  analystA2A: "/eve/analyst/v1/a2a",
  verifierA2A: "/eve/verifier/v1/a2a",
} as const;

/** A string with at least one character. */
const NonEmpty = Schema.String.check(Schema.isMinLength(1));

export const ProtocolKindSchema = Schema.Literals(["web", "a2a", "mcp", "acp", "remote-eve"]);
export type ProtocolKind = typeof ProtocolKindSchema.Type;

export const StorageBackendSchema = Schema.Literals(["vercel-blob", "local"]);
export type StorageBackend = typeof StorageBackendSchema.Type;

export const PeerStatusSchema = Schema.Literals(["online", "unreachable", "local-built-in"]);
export type PeerStatus = typeof PeerStatusSchema.Type;

export const A2AAgentSkillSchema = Schema.Struct({
  id: NonEmpty,
  name: NonEmpty,
  description: Schema.optionalKey(Schema.String),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type A2AAgentSkill = typeof A2AAgentSkillSchema.Type;

/** The normalized card the mesh stores; see `normalizeAgentCard` for the raw A2A wire shapes. */
export const A2AAgentCardSchema = Schema.Struct({
  name: NonEmpty,
  description: Schema.optionalKey(Schema.String),
  url: NonEmpty,
  version: Schema.optionalKey(Schema.String),
  skills: Schema.Array(A2AAgentSkillSchema),
  capabilities: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
});
export type A2AAgentCard = typeof A2AAgentCardSchema.Type;

export const RegisteredPeerSchema = Schema.Struct({
  slug: NonEmpty,
  name: NonEmpty,
  cardUrl: Schema.String,
  rpcUrl: NonEmpty,
  protocol: Schema.Literals(["a2a", "remote-eve"]),
  status: PeerStatusSchema,
  card: A2AAgentCardSchema,
  generatedToolName: NonEmpty,
  registeredAt: Schema.String,
  lastProbedAt: Schema.String,
});
export type RegisteredPeer = typeof RegisteredPeerSchema.Type;

export const EnvelopeStatusSchema = Schema.Literals(["ok", "awaiting_approval", "error"]);
export type EnvelopeStatus = typeof EnvelopeStatusSchema.Type;

export const ProtocolEnvelopeSchema = Schema.Struct({
  envelopeId: NonEmpty,
  timestamp: Schema.String,
  protocol: ProtocolKindSchema,
  source: Schema.String,
  target: Schema.String,
  method: Schema.String,
  principalId: Schema.String,
  forwardedPrincipal: Schema.Boolean,
  latencyMs: Schema.Finite,
  status: EnvelopeStatusSchema,
  summary: Schema.String,
  payloadPreview: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  isSample: Schema.optionalKey(Schema.Boolean),
});
export type ProtocolEnvelope = typeof ProtocolEnvelopeSchema.Type;

export const TopologyNodeKindSchema = Schema.Literals(["client", "hub", "workspace-agent", "external-a2a"]);
export type TopologyNodeKind = typeof TopologyNodeKindSchema.Type;

export const TopologyNodeSchema = Schema.Struct({
  id: NonEmpty,
  label: Schema.String,
  kind: TopologyNodeKindSchema,
  protocols: Schema.Array(ProtocolKindSchema),
  status: PeerStatusSchema,
});
export type TopologyNode = typeof TopologyNodeSchema.Type;

export const TopologyEdgeSchema = Schema.Struct({
  from: NonEmpty,
  to: NonEmpty,
  protocol: ProtocolKindSchema,
  label: Schema.String,
  active: Schema.Boolean,
});
export type TopologyEdge = typeof TopologyEdgeSchema.Type;

export const MeshTopologySchema = Schema.Struct({
  storageBackend: StorageBackendSchema,
  updatedAt: Schema.String,
  nodes: Schema.Array(TopologyNodeSchema),
  edges: Schema.Array(TopologyEdgeSchema),
  peers: Schema.Array(RegisteredPeerSchema),
  /**
   * Which model the hub runs on: absent or `gateway` for AI Gateway, `offline-demo` under
   * `pnpm demo`, `anthropic` when it calls Anthropic directly (only `ANTHROPIC_API_KEY` set).
   */
  hubModel: Schema.optionalKey(Schema.Literals(["gateway", "offline-demo", "anthropic"])),
  /** The hub's native model ID when `hubModel` is `anthropic`, such as `claude-opus-5-5`. */
  hubModelId: Schema.optionalKey(Schema.String),
});
export type MeshTopology = typeof MeshTopologySchema.Type;

// ---------------------------------------------------------------------------------------------
// API DTOs for /eve/hub/v1/mesh/*
// ---------------------------------------------------------------------------------------------

/** `POST /eve/hub/v1/mesh/peers` body. */
export const RegisterPeerRequestSchema = Schema.Struct({
  slug: Schema.optionalKey(Schema.String),
  url: Schema.String,
  name: Schema.optionalKey(Schema.String),
});
export type RegisterPeerRequest = typeof RegisterPeerRequestSchema.Type;

/** `DELETE /eve/hub/v1/mesh/peers` body (the slug may also come as `?slug=`). */
export const RemovePeerRequestSchema = Schema.Struct({
  slug: Schema.optionalKey(Schema.String),
});
export type RemovePeerRequest = typeof RemovePeerRequestSchema.Type;

/** `GET /eve/hub/v1/mesh/peers`. */
export const PeersResponseSchema = Schema.Struct({
  storageBackend: StorageBackendSchema,
  peers: Schema.Array(RegisteredPeerSchema),
});
export type PeersResponse = typeof PeersResponseSchema.Type;

/** `GET /eve/hub/v1/mesh/envelopes`. */
export const EnvelopesResponseSchema = Schema.Struct({
  storageBackend: StorageBackendSchema,
  envelopes: Schema.Array(ProtocolEnvelopeSchema),
});
export type EnvelopesResponse = typeof EnvelopesResponseSchema.Type;

/** `POST /eve/hub/v1/mesh/peers` success. */
export const RegisterPeerResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  storageBackend: StorageBackendSchema,
  peer: RegisteredPeerSchema,
  probed: Schema.Boolean,
});
export type RegisterPeerResponse = typeof RegisterPeerResponseSchema.Type;

/** `DELETE /eve/hub/v1/mesh/peers` success. */
export const RemovePeerResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  storageBackend: StorageBackendSchema,
  slug: Schema.String,
});
export type RemovePeerResponse = typeof RemovePeerResponseSchema.Type;

/** Every mesh route's failure body. */
export const MeshErrorResponseSchema = Schema.Struct({
  ok: Schema.Literal(false),
  error: Schema.String,
});
export type MeshErrorResponse = typeof MeshErrorResponseSchema.Type;
