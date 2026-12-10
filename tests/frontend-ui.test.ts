import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";

import {
  buildMeshHealthSpec,
  decodeJsonRenderSpec,
  extractJsonRenderSpecs,
  JsonRenderSpecSchema,
  meshCatalog,
  meshHealthStats,
} from "../app/_lib/gen-ui";
import {
  AGENT_CARD_PIN,
  assignLanes,
  buildGraph,
  PIN_CHAR_W,
  routeEnvelope,
  TRUST_ZONE,
  type MeshGraph,
} from "../app/_components/mesh-graph";
import { mapEveToolState, type EveToolState } from "../components/ai-elements/tool-state";
import type { MeshTopology } from "../lib/contracts";
import { makeEnvelope, makePeer } from "./fixtures";

function topologyFor(peers: MeshTopology["peers"]): MeshTopology {
  return {
    storageBackend: "local",
    updatedAt: "2026-12-08T12:00:00.000Z",
    nodes: [
      { id: "hub", label: "hub", kind: "hub", protocols: ["web", "a2a"], status: "local-built-in" },
      { id: "analyst", label: "analyst", kind: "workspace-agent", protocols: ["a2a"], status: "local-built-in" },
    ],
    edges: [{ from: "hub", to: "analyst", protocol: "a2a", label: "a2a_analyst", active: true }],
    peers,
  };
}

function elementsOfType(spec: ReturnType<typeof buildMeshHealthSpec>, type: string) {
  return Object.values(spec.elements).filter((e) => e.type === type);
}

describe("mapEveToolState", () => {
  const cases: readonly [EveToolState, string][] = [
    ["streaming", "input-streaming"],
    ["requested", "input-available"],
    ["running", "input-available"],
    ["approval", "approval-requested"],
    ["blocked", "approval-requested"],
    ["completed", "output-available"],
    ["failed", "output-error"],
    ["rejected", "output-denied"],
    ["cancelled", "output-error"],
  ];

  it.each(cases)("maps eve %s to AI SDK %s", (eve, ai) => {
    expect(mapEveToolState(eve)).toBe(ai);
  });
});

describe("buildMeshHealthSpec", () => {
  it("builds a spec that decodes and passes the shadcn catalog's own prop validation", () => {
    const peers = [makePeer("analyst"), makePeer("acme", { status: "unreachable" })];
    const envelopes = [
      makeEnvelope({ protocol: "a2a", forwardedPrincipal: true, latencyMs: 100 }),
      makeEnvelope({ protocol: "mcp", forwardedPrincipal: false, latencyMs: 300 }),
      makeEnvelope({ protocol: "web", forwardedPrincipal: false, latencyMs: 20 }),
    ];
    const spec = buildMeshHealthSpec(topologyFor(peers), peers, envelopes, "vercel-blob");

    expect(spec.root).toBe("root");
    expect(spec.elements.root?.type).toBe("Card");
    expect(Schema.decodeUnknownExit(JsonRenderSpecSchema)(spec)._tag).toBe("Success");
    const validation = meshCatalog.validate(spec);
    expect(validation.error?.issues ?? []).toEqual([]);
    expect(validation.success).toBe(true);
  });

  it("reports forwarding on cross-agent hops only, and the hop success rate", () => {
    const envelopes = [
      makeEnvelope({ protocol: "a2a", forwardedPrincipal: true }),
      makeEnvelope({ protocol: "a2a", forwardedPrincipal: false, status: "error" }),
      // A browser turn never forwards a principal; it must not drag the hop percentage down.
      makeEnvelope({ protocol: "web", forwardedPrincipal: false }),
    ];
    const stats = meshHealthStats([], envelopes);
    expect(stats.forwardedPct).toBe(50);
    expect(stats.successPct).toBe(67);
    expect(stats.errors).toBe(1);

    const spec = buildMeshHealthSpec(null, [], envelopes, null);
    const progress = elementsOfType(spec, "Progress").map((e) => e.props.value);
    expect(progress).toEqual([50, 67]);
    expect(elementsOfType(spec, "Alert")[0]?.props).toMatchObject({ type: "error", title: "1 hop failed" });
  });

  it("prioritises pending approvals over unreachable peers in the governance alert", () => {
    const peers = [makePeer("acme", { status: "unreachable" })];
    const spec = buildMeshHealthSpec(null, peers, [makeEnvelope({ status: "awaiting_approval" })], "local");
    expect(elementsOfType(spec, "Alert")[0]?.props).toMatchObject({ type: "warning" });
    expect(String(elementsOfType(spec, "Alert")[0]?.props.title)).toContain("awaiting approval");
  });

  it("lists every protocol in the table and every peer in the accordion", () => {
    const peers = [makePeer("analyst"), makePeer("verifier")];
    const spec = buildMeshHealthSpec(topologyFor(peers), peers, [makeEnvelope({ protocol: "acp" })], "local");
    const table = elementsOfType(spec, "Table")[0]!;
    expect((table.props.rows as string[][]).map((row) => row[0])).toEqual(["web", "acp", "mcp", "a2a", "remote-eve"]);
    const accordion = elementsOfType(spec, "Accordion")[0]!;
    expect((accordion.props.items as { title: string }[]).map((i) => i.title)).toEqual([
      "Peer analyst · a2a_analyst · online",
      "Peer verifier · a2a_verifier · online",
    ]);
  });

  it("shows an empty mesh without an accordion and with a neutral alert", () => {
    const spec = buildMeshHealthSpec(null, [], [], null);
    expect(elementsOfType(spec, "Accordion")).toHaveLength(0);
    expect(elementsOfType(spec, "Alert")[0]?.props).toMatchObject({ type: "info", title: "No traffic yet" });
    expect(meshCatalog.validate(spec).success).toBe(true);
  });

  it("every child key points at a defined element", () => {
    const spec = buildMeshHealthSpec(topologyFor([]), [], [makeEnvelope()], "local");
    for (const element of Object.values(spec.elements)) {
      for (const child of element.children ?? []) expect(spec.elements).toHaveProperty(child);
    }
  });
});

describe("extractJsonRenderSpecs", () => {
  const spec = {
    root: "card",
    elements: {
      card: { type: "Card", props: { title: "Hops" }, children: ["text"] },
      text: { type: "Text", props: { text: "2 hops" } },
    },
  };

  it("pulls json-render fences out of the markdown and decodes them", () => {
    const markdown = `Here is the report.\n\n\`\`\`json-render\n${JSON.stringify(spec, null, 2)}\n\`\`\`\n\nDone.`;
    const result = extractJsonRenderSpecs(markdown);
    expect(result.specs).toHaveLength(1);
    expect(result.specs[0]?.elements.card?.children).toEqual(["text"]);
    expect(result.markdown).toBe("Here is the report.\n\nDone.");
    expect(result.invalid).toBe(0);
    expect(result.pending).toBe(false);
  });

  it("leaves ordinary code fences alone", () => {
    const markdown = "```json\n{\"a\": 1}\n```";
    expect(extractJsonRenderSpecs(markdown)).toMatchObject({ markdown, specs: [], invalid: 0, pending: false });
  });

  it("drops fences that fail the Effect schema: unknown components, dangling children, bad JSON", () => {
    const unknownComponent = { root: "x", elements: { x: { type: "Script", props: {} } } };
    const dangling = { root: "card", elements: { card: { type: "Card", props: {}, children: ["ghost"] } } };
    const markdown = [unknownComponent, dangling]
      .map((s) => `\`\`\`json-render\n${JSON.stringify(s)}\n\`\`\``)
      .concat("```json-render\n{not json\n```")
      .join("\n\ntext\n\n");
    const result = extractJsonRenderSpecs(markdown);
    expect(result.specs).toEqual([]);
    expect(result.invalid).toBe(3);
    expect(result.markdown).not.toContain("json-render");
  });

  it("withholds a spec fence that is still streaming", () => {
    const result = extractJsonRenderSpecs('Building the card…\n\n```json-render\n{"root": "card", "elem');
    expect(result).toMatchObject({ markdown: "Building the card…", specs: [], pending: true });
  });

  it("decodeJsonRenderSpec returns a mutable copy, not the input", () => {
    const decoded = decodeJsonRenderSpec(spec);
    expect(decoded).not.toBeNull();
    expect(decoded).not.toBe(spec);
    expect(decoded?.elements.text?.children).toEqual([]);
    expect(decodeJsonRenderSpec({ root: "", elements: {} })).toBeNull();
  });
});

/** Splits an orthogonal path into its straight segments. */
function segmentsOf(d: string): { x1: number; y1: number; x2: number; y2: number }[] {
  const tokens = d.match(/[MHV]\s*-?[\d.]+(?:\s+-?[\d.]+)?/g) ?? [];
  const out: { x1: number; y1: number; x2: number; y2: number }[] = [];
  let x = 0;
  let y = 0;
  for (const token of tokens) {
    const [cmd, ...nums] = token.trim().split(/\s+|(?<=[MHV])/).filter(Boolean);
    const values = nums.map(Number);
    if (cmd === "M") [x, y] = values as [number, number];
    else if (cmd === "H") {
      out.push({ x1: x, y1: y, x2: values[0]!, y2: y });
      x = values[0]!;
    } else if (cmd === "V") {
      out.push({ x1: x, y1: y, x2: x, y2: values[0]! });
      y = values[0]!;
    }
  }
  return out;
}

function pinBoxes(graph: MeshGraph) {
  return graph.edges.map((e) => ({
    id: e.id,
    x1: e.pin.x,
    x2: e.pin.x + e.pin.text.length * PIN_CHAR_W,
    y1: e.pin.y - 12,
    y2: e.pin.y + 3,
  }));
}

describe("buildGraph schematic layout", () => {
  const external = makePeer("ext-risk-auditor", { protocol: "remote-eve" });
  const graph = buildGraph(null, [external]);

  it("routes every trace orthogonally", () => {
    for (const edge of graph.edges) {
      expect(edge.d).toMatch(/^M[\d.]+ [\d.]+( [HV][\d.]+)+$/);
      for (const seg of segmentsOf(edge.d)) expect(seg.x1 === seg.x2 || seg.y1 === seg.y2).toBe(true);
    }
  });

  it("keeps the hub and workspace agents inside the trust zone and partner peers outside it", () => {
    for (const node of graph.nodes) {
      const inside = node.x >= TRUST_ZONE.x && node.x + node.w <= TRUST_ZONE.right;
      if (node.kind === "hub" || node.kind === "workspace-agent") expect(inside, node.id).toBe(true);
      if (node.kind === "client") expect(node.x + node.w).toBeLessThan(TRUST_ZONE.x);
      if (node.kind === "external-a2a") expect(node.x).toBeGreaterThan(TRUST_ZONE.right);
    }
  });

  it("prints each front door's pinout", () => {
    const pins = graph.edges.map((e) => e.pin.text);
    expect(pins).toEqual(
      expect.arrayContaining(["eve acp --url", "/eve/hub/mcp", "/eve/hub/v1", "/eve/analyst/a2a", "/eve/verifier/a2a", AGENT_CARD_PIN]),
    );
  });

  it("puts the ctx.ask gate on the cross-boundary trace and the Agent Card pin below it", () => {
    const edge = graph.edges.find((e) => e.to === "ext-risk-auditor")!;
    const node = graph.byId.get("ext-risk-auditor")!;
    expect(edge.protocol).toBe("remote-eve");
    expect(edge.gate).toEqual({ x: TRUST_ZONE.right, y: node.cy });
    expect(edge.pin.text).toBe(AGENT_CARD_PIN);
    expect(edge.pin.y - 12).toBeGreaterThan(node.cy);
    expect(edge.pin.x + AGENT_CARD_PIN.length * PIN_CHAR_W).toBeLessThan(edge.gate!.x - 10);
    expect(graph.edges.filter((e) => e.gate)).toHaveLength(1);
  });

  it("never overlaps two pin labels, even with a crowded registry", () => {
    const crowded = buildGraph(null, [
      external,
      makePeer("acme", { status: "local-built-in" }),
      makePeer("partner-two"),
      makePeer("partner-three"),
    ]);
    for (const g of [graph, crowded]) {
      const boxes = pinBoxes(g);
      for (const a of boxes)
        for (const b of boxes) {
          if (a.id >= b.id) continue;
          const overlap = a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;
          expect(overlap, `${a.id} / ${b.id}`).toBe(false);
        }
    }
  });

  it("gives bent traces their own lanes so no two vertical runs share a column", () => {
    const crowded = buildGraph(null, [makePeer("a"), makePeer("b"), makePeer("c"), makePeer("d")]);
    const verticals = crowded.edges.flatMap((e) => segmentsOf(e.d).filter((s) => s.x1 === s.x2 && s.y1 !== s.y2));
    for (const a of verticals)
      for (const b of verticals) {
        if (a === b || a.x1 !== b.x1) continue;
        const [a1, a2] = [Math.min(a.y1, a.y2), Math.max(a.y1, a.y2)];
        const [b1, b2] = [Math.min(b.y1, b.y2), Math.max(b.y1, b.y2)];
        expect(a1 < b2 && b1 < a2).toBe(false);
      }
  });

  it("nests climbing and descending lanes", () => {
    const lanes = assignLanes(
      [
        { y0: 100, y1: 50 },
        { y0: 150, y1: 120 },
        { y0: 200, y1: 200 },
        { y0: 240, y1: 300 },
        { y0: 280, y1: 400 },
      ],
      300,
      400,
    );
    expect(lanes[2]).toBeNull();
    expect(lanes[0]!).toBeLessThan(lanes[1]!);
    expect(lanes[3]!).toBeGreaterThan(lanes[4]!);
  });

  it("routes a client-to-agent envelope across the hub in two hops", () => {
    const segments = routeEnvelope(graph, {
      envelopeId: "e1",
      timestamp: "2026-12-08T12:00:00.000Z",
      protocol: "mcp",
      source: "mcp-client",
      target: "analyst",
      method: "tools/call",
      principalId: "user:test",
      forwardedPrincipal: true,
      latencyMs: 10,
      status: "ok",
      summary: "",
    });
    expect(segments.map((s) => s.arriveAt)).toEqual(["hub", "analyst"]);
  });
});
