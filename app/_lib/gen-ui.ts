import { defineCatalog, type Spec } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { shadcnComponentDefinitions } from "@json-render/shadcn/catalog";
import { Option, Schema } from "effect";

import type { MeshTopology, ProtocolEnvelope, ProtocolKind, RegisteredPeer } from "@/lib/contracts";

/**
 * Generative UI for the studio. The catalog holds only prebuilt `@json-render/shadcn` definitions;
 * every spec this module produces or accepts is decoded with an Effect `Schema` first, so neither
 * the health card nor a spec the hub writes into chat can reach the renderer malformed.
 *
 * Pure and browser-safe: no React, no `node:*`, no clock reads.
 */
export const meshCatalog = defineCatalog(schema, {
  components: {
    Card: shadcnComponentDefinitions.Card,
    Stack: shadcnComponentDefinitions.Stack,
    Grid: shadcnComponentDefinitions.Grid,
    Heading: shadcnComponentDefinitions.Heading,
    Text: shadcnComponentDefinitions.Text,
    Badge: shadcnComponentDefinitions.Badge,
    Alert: shadcnComponentDefinitions.Alert,
    Table: shadcnComponentDefinitions.Table,
    Progress: shadcnComponentDefinitions.Progress,
    Separator: shadcnComponentDefinitions.Separator,
    Accordion: shadcnComponentDefinitions.Accordion,
    Tabs: shadcnComponentDefinitions.Tabs,
  },
  actions: {},
});

export const GEN_UI_COMPONENTS = [
  "Card",
  "Stack",
  "Grid",
  "Heading",
  "Text",
  "Badge",
  "Alert",
  "Table",
  "Progress",
  "Separator",
  "Accordion",
  "Tabs",
] as const;
export type GenUiComponent = (typeof GEN_UI_COMPONENTS)[number];

// ---------------------------------------------------------------------------------------------
// Spec schema
// ---------------------------------------------------------------------------------------------

const ElementSchema = Schema.Struct({
  type: Schema.Literals(GEN_UI_COMPONENTS),
  props: Schema.Record(Schema.String, Schema.Unknown),
  children: Schema.optionalKey(Schema.Array(Schema.String)),
});

/**
 * A flat json-render spec limited to the mesh catalog. The filter rejects a spec whose root or
 * child keys point at elements it doesn't define, which the renderer would otherwise drop silently.
 */
export const JsonRenderSpecSchema = Schema.Struct({
  root: Schema.String.check(Schema.isMinLength(1)),
  elements: Schema.Record(Schema.String, ElementSchema),
  state: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
}).check(
  Schema.makeFilter((spec) => {
    const issues: Schema.FilterIssue[] = [];
    if (!(spec.root in spec.elements)) {
      issues.push({ path: ["root"], issue: `root "${spec.root}" is not an element` });
    }
    for (const [key, element] of Object.entries(spec.elements)) {
      for (const child of element.children ?? []) {
        if (!(child in spec.elements)) {
          issues.push({ path: ["elements", key, "children"], issue: `unknown child "${child}"` });
        }
      }
    }
    return issues;
  }),
);
export type JsonRenderSpec = typeof JsonRenderSpecSchema.Type;

const decodeSpec = Schema.decodeUnknownOption(JsonRenderSpecSchema);
const decodeSpecJson = Schema.decodeUnknownOption(Schema.fromJsonString(JsonRenderSpecSchema));

/** Copies a decoded (deeply readonly) spec into the mutable shape `@json-render/react` takes. */
function toSpec(decoded: JsonRenderSpec): Spec {
  const elements: Spec["elements"] = {};
  for (const [key, element] of Object.entries(decoded.elements)) {
    elements[key] = { type: element.type, props: { ...element.props }, children: [...(element.children ?? [])] };
  }
  return decoded.state ? { root: decoded.root, elements, state: { ...decoded.state } } : { root: decoded.root, elements };
}

/** Decodes an unknown value as a mesh-catalog spec; `null` when it isn't one. */
export function decodeJsonRenderSpec(value: unknown): Spec | null {
  return Option.match(decodeSpec(value), { onNone: () => null, onSome: toSpec });
}

// ---------------------------------------------------------------------------------------------
// Specs inside chat markdown
// ---------------------------------------------------------------------------------------------

const SPEC_FENCE = /```(?:json-render|jsonrender|json-ui)[^\n]*\n([\s\S]*?)\n?```/g;
const OPEN_SPEC_FENCE = /```(?:json-render|jsonrender|json-ui)[^\n]*(?:\n[\s\S]*)?$/;

export interface ExtractedSpecs {
  /** The markdown with every spec fence removed, ready for Streamdown. */
  readonly markdown: string;
  /** Specs that decoded, in document order. */
  readonly specs: readonly Spec[];
  /** Fences whose body did not decode; they are left out of `markdown` too. */
  readonly invalid: number;
  /** A spec fence is still open (the reply is streaming); its partial body was left out. */
  readonly pending: boolean;
}

/**
 * Pulls ```json-render fences out of a chat reply and decodes each body as a mesh-catalog spec.
 * A fence that is still streaming is withheld rather than shown as half a code block.
 */
export function extractJsonRenderSpecs(markdown: string): ExtractedSpecs {
  const specs: Spec[] = [];
  let invalid = 0;
  let rest = markdown.replace(SPEC_FENCE, (_match, body: string) => {
    const decoded = decodeSpecJson(body.trim());
    if (Option.isSome(decoded)) specs.push(toSpec(decoded.value));
    else invalid += 1;
    return "";
  });
  const open = OPEN_SPEC_FENCE.exec(rest);
  if (open) rest = rest.slice(0, open.index);
  return {
    markdown: rest.replace(/\n{3,}/g, "\n\n").trim(),
    specs,
    invalid,
    pending: open !== null,
  };
}

// ---------------------------------------------------------------------------------------------
// Mesh governance & protocol health card
// ---------------------------------------------------------------------------------------------

const PROTOCOL_ORDER: readonly ProtocolKind[] = ["web", "acp", "mcp", "a2a", "remote-eve"];

export interface MeshHealthStats {
  readonly envelopeCount: number;
  readonly forwardedPct: number;
  readonly successPct: number;
  readonly awaitingApproval: number;
  readonly errors: number;
  readonly p50LatencyMs: number | null;
  readonly peersOnline: number;
  readonly peersUnreachable: number;
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function pct(part: number, whole: number): number {
  return whole === 0 ? 0 : Math.round((part / whole) * 100);
}

export function meshHealthStats(
  peers: readonly RegisteredPeer[],
  envelopes: readonly ProtocolEnvelope[],
): MeshHealthStats {
  // Browser turns run as the signed-in user already; forwarding only means something on hops.
  const hops = envelopes.filter((e) => e.protocol !== "web");
  return {
    envelopeCount: envelopes.length,
    forwardedPct: pct(hops.filter((e) => e.forwardedPrincipal).length, hops.length),
    successPct: pct(envelopes.filter((e) => e.status === "ok").length, envelopes.length),
    awaitingApproval: envelopes.filter((e) => e.status === "awaiting_approval").length,
    errors: envelopes.filter((e) => e.status === "error").length,
    p50LatencyMs: median(envelopes.map((e) => e.latencyMs)),
    peersOnline: peers.filter((p) => p.status !== "unreachable").length,
    peersUnreachable: peers.filter((p) => p.status === "unreachable").length,
  };
}

function formatMs(ms: number | null): string {
  return ms === null ? "—" : `${Math.round(ms)} ms`;
}

/**
 * Builds the studio's live **Mesh Governance & Protocol Health** card from what `useMesh` polls.
 * Every prop the shadcn definitions mark nullable is written out (as `null` when unused), so the
 * spec also passes `meshCatalog.validate`.
 */
export function buildMeshHealthSpec(
  topology: MeshTopology | null,
  peers: readonly RegisteredPeer[],
  envelopes: readonly ProtocolEnvelope[],
  storageBackend: string | null,
): Spec {
  const stats = meshHealthStats(peers, envelopes);
  const nodes = topology?.nodes.length ?? 0;
  const links = topology?.edges.length ?? 0;
  const backend = storageBackend ?? topology?.storageBackend ?? null;

  const elements: Record<string, { type: GenUiComponent; props: Record<string, unknown>; children: string[] }> = {};
  const add = (key: string, type: GenUiComponent, props: Record<string, unknown>, children: string[] = []) => {
    elements[key] = { type, props, children };
    return key;
  };

  const metric = (key: string, label: string, value: string) =>
    add(key, "Stack", { direction: "vertical", gap: "sm", align: null, justify: null, className: null }, [
      add(`${key}-label`, "Text", { text: label, variant: "caption" }),
      add(`${key}-value`, "Heading", { text: value, level: "h3" }),
    ]);

  const governance =
    stats.errors > 0
      ? {
          title: `${stats.errors} hop${stats.errors === 1 ? "" : "s"} failed`,
          message: "Open the envelope stream to inspect the failing payloads.",
          type: "error",
        }
      : stats.awaitingApproval > 0
        ? {
            title: `${stats.awaitingApproval} cross-boundary hop${stats.awaitingApproval === 1 ? "" : "s"} awaiting approval`,
            message: "The hub paused with ctx.ask before data leaves the workspace.",
            type: "warning",
          }
        : stats.peersUnreachable > 0
          ? {
              title: `${stats.peersUnreachable} peer${stats.peersUnreachable === 1 ? "" : "s"} unreachable`,
              message: "The hub keeps their a2a_<slug> tools registered but cannot reach their Agent Cards.",
              type: "warning",
            }
          : envelopes.length === 0
            ? { title: "No traffic yet", message: "Send a preset to the hub to see governed hops.", type: "info" }
            : {
                title: "Every hop is governed",
                message: `Principal forwarded on ${stats.forwardedPct}% of cross-agent hops.`,
                type: "success",
              };

  const protocolRows = PROTOCOL_ORDER.map((protocol) => {
    const subset = envelopes.filter((e) => e.protocol === protocol);
    return [
      protocol,
      String(subset.length),
      subset.length === 0 ? "—" : `${pct(subset.filter((e) => e.forwardedPrincipal).length, subset.length)}%`,
      formatMs(median(subset.map((e) => e.latencyMs))),
      String(subset.filter((e) => e.status === "error").length),
    ];
  });

  const badges = [
    add("badge-backend", "Badge", {
      text: backend === "vercel-blob" ? "vercel blob" : backend === "local" ? "local store" : "store unknown",
      variant: "outline",
    }),
    add("badge-peers", "Badge", {
      text: `${stats.peersOnline}/${peers.length} peers reachable`,
      variant: stats.peersUnreachable > 0 ? "destructive" : "secondary",
    }),
    add("badge-approval", "Badge", {
      text: `${stats.awaitingApproval} awaiting approval`,
      variant: stats.awaitingApproval > 0 ? "destructive" : "secondary",
    }),
  ];

  const body = [
    add("badges", "Stack", { direction: "horizontal", gap: "sm", align: "center", justify: null, className: null }, badges),
    add("metrics", "Grid", { columns: 4, gap: "md", className: null }, [
      metric("m-peers", "Peers", String(peers.length)),
      metric("m-envelopes", "Envelopes", String(stats.envelopeCount)),
      metric("m-forwarded", "Principal forwarded", `${stats.forwardedPct}%`),
      metric("m-latency", "p50 latency", formatMs(stats.p50LatencyMs)),
    ]),
    add("forwarded", "Progress", { value: stats.forwardedPct, max: 100, label: "Principal forwarding on hops" }),
    add("success", "Progress", { value: stats.successPct, max: 100, label: "Hop success" }),
    add("governance", "Alert", governance),
    add("divider", "Separator", { orientation: "horizontal" }),
    add("protocols", "Table", {
      columns: ["Protocol", "Envelopes", "Forwarded", "p50", "Errors"],
      rows: protocolRows,
      caption: null,
    }),
  ];
  if (peers.length > 0) {
    body.push(
      add("peers", "Accordion", {
        type: "multiple",
        items: peers.map((peer) => ({
          title: `${peer.name} · ${peer.generatedToolName} · ${peer.status}`,
          content: `${peer.card.skills.length} skill${peer.card.skills.length === 1 ? "" : "s"}${
            peer.card.skills.length > 0 ? `: ${peer.card.skills.map((s) => s.name).join(", ")}` : ""
          } · ${peer.rpcUrl}`,
        })),
      }),
    );
  }

  add("root", "Card", {
    title: "Mesh governance & protocol health",
    description: `${nodes} nodes · ${links} links · ${stats.envelopeCount} envelopes`,
    maxWidth: "full",
    centered: null,
    className: null,
  }, [add("body", "Stack", { direction: "vertical", gap: "md", align: null, justify: null, className: null }, body)]);

  // Decode what we built: a typo in a component name or a dangling child key fails loudly here.
  return toSpec(Schema.decodeUnknownSync(JsonRenderSpecSchema)({ root: "root", elements }));
}
