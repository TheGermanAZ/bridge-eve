import { describe, expect, it } from "@effect/vitest";

import { decodeJsonRenderSpec, extractJsonRenderSpecs } from "../app/_lib/gen-ui";
import {
  ASK_ZONE_GAP,
  buildMesh,
  edgeTraffic,
  heldEnvelopes,
  layoutFlow,
  placeAsk,
  routeEnvelope,
  type FlowLayout,
} from "../app/_components/mesh-graph";
import { mapEveToolState, type EveToolState } from "../components/ai-elements/tool-state";
import { makeEnvelope, makePeer } from "./fixtures";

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

function inside(layout: FlowLayout, id: string): boolean {
  const r = layout.rects.get(id)!;
  const z = layout.zone;
  return r.x >= z.x0 && r.x + r.w <= z.x1 && r.y >= z.y0 && r.y + r.h <= z.y1;
}

describe("buildMesh", () => {
  const peers = [
    makePeer("analyst", { status: "local-built-in", protocol: "remote-eve" }),
    makePeer("verifier", { status: "local-built-in", protocol: "remote-eve" }),
    makePeer("acme-research"),
  ];

  it("falls back to the hub's usual shape and adds registered peers", () => {
    const model = buildMesh(null, peers);
    expect(model.clients.map((n) => n.id)).toEqual(["web-client", "mcp-client", "a2a-client", "acp-client"]);
    expect(model.workspace.map((n) => n.id)).toEqual(["analyst", "verifier"]);
    expect(model.external.map((n) => n.id)).toEqual(["acme-research"]);
    expect(model.hub.label).toBe("Federation hub");
  });

  it("marks only hops to external peers as leaving the trust zone", () => {
    const model = buildMesh(null, peers);
    expect(model.edges.filter((e) => e.external).map((e) => e.id)).toEqual(["hub>acme-research"]);
    expect(model.edges.find((e) => e.id === "hub>analyst")?.protocol).toBe("remote-eve");
  });

  it("names each node from what the app knows: front door, skills, host and card version", () => {
    const model = buildMesh(null, peers);
    expect(model.byId.get("mcp-client")?.meta).toBe("/eve/hub/v1/mcp");
    expect(model.byId.get("analyst")?.meta).toBe("answer");
    expect(model.byId.get("acme-research")?.meta).toBe("acme-research.example.com · 1.0.0");
  });
});

describe("routing envelopes onto strands", () => {
  const model = buildMesh(null, [makePeer("acme-research")]);

  it("routes a client-to-agent envelope across the hub in two hops", () => {
    const segments = routeEnvelope(model, { protocol: "mcp", source: "mcp-client", target: "analyst" });
    expect(segments.map((s) => s.arriveAt)).toEqual(["hub", "analyst"]);
  });

  it("counts traffic per strand", () => {
    const traffic = edgeTraffic(model, [
      makeEnvelope({ source: "hub", target: "acme-research" }),
      makeEnvelope({ source: "hub", target: "acme-research" }),
      makeEnvelope({ protocol: "acp", source: "acp-client", target: "hub" }),
    ]);
    expect(traffic.get("hub>acme-research")?.count).toBe(2);
    expect(traffic.get("acp-client>hub")?.count).toBe(1);
    expect(traffic.get("hub>verifier")?.count).toBe(0);
  });

  it("keeps a hold until a later ok or error envelope settles the same hop", () => {
    const held = makeEnvelope({ status: "awaiting_approval" });
    const other = makeEnvelope({ target: "verifier" });
    expect(heldEnvelopes([other, held]).map((e) => e.envelopeId)).toEqual([held.envelopeId]);
    const denied = makeEnvelope({ status: "error", latencyMs: 0 });
    expect(heldEnvelopes([denied, other, held])).toEqual([]);
  });
});

describe("layoutFlow", () => {
  const peers = [makePeer("acme-research"), makePeer("legacy", { status: "unreachable" })];
  const model = buildMesh(null, peers);

  it.each([
    [1064, 836],
    [760, 640],
  ])("keeps the hub and workspace agents inside the zone and partners outside it at %ix%i", (W, H) => {
    const layout = layoutFlow(model, W, H);
    expect(layout.vertical).toBe(false);
    for (const id of ["hub", "analyst", "verifier"]) expect(inside(layout, id), id).toBe(true);
    for (const id of ["acme-research", "legacy"]) expect(layout.rects.get(id)!.x).toBeGreaterThan(layout.zone.x1);
    for (const c of model.clients) expect(layout.rects.get(c.id)!.x + layout.rects.get(c.id)!.w).toBeLessThan(layout.zone.x0);
  });

  it("puts a ctx.ask gate exactly where each external strand crosses the zone border", () => {
    const layout = layoutFlow(model, 1064, 836);
    for (const edge of model.edges) {
      const gate = layout.curves.get(edge.id)!.gate;
      if (!edge.external) {
        expect(gate).toBeUndefined();
        continue;
      }
      expect(gate!.x).toBeCloseTo(layout.zone.x1, 0);
      expect(gate!.s).toBeGreaterThan(0);
      expect(gate!.s).toBeLessThan(1);
    }
  });

  it("runs top to bottom on a phone and grows to fit", () => {
    const layout = layoutFlow(model, 390, 0, 300);
    expect(layout.vertical).toBe(true);
    expect(inside(layout, "hub")).toBe(true);
    const acme = layout.rects.get("acme-research")!;
    expect(acme.y).toBeGreaterThanOrEqual(layout.zone.y1 + 300);
    expect(layout.H).toBeGreaterThan(acme.y + acme.h);
    for (const r of layout.rects.values()) expect(r.x + r.w).toBeLessThanOrEqual(390);
  });
});

describe("placeAsk", () => {
  const model = buildMesh(null, [makePeer("acme-research"), makePeer("legacy")]);
  const box = { w: 328, h: 230 };

  it.each([
    [1064, 836],
    [1440 - 376, 900 - 64],
    [900, 700],
  ])("keeps the callout clear of the trust-zone border at %ix%i", (W, H) => {
    const layout = layoutFlow(model, W, H);
    for (const edgeId of ["hub>acme-research", "hub>legacy"]) {
      const at = placeAsk(layout, edgeId, box)!;
      expect(at.left).toBeGreaterThanOrEqual(layout.zone.x1 + ASK_ZONE_GAP);
      expect(at.top).toBeGreaterThanOrEqual(0);
      expect(at.ox).toBeGreaterThanOrEqual(14);
      expect(at.ox).toBeLessThanOrEqual(box.w - 14);
    }
  });

  it("sits above a single peer card instead of on top of it", () => {
    const lone = buildMesh(null, [makePeer("sample-external-research")]);
    const layout = layoutFlow(lone, 904, 736);
    const at = placeAsk(layout, "hub>sample-external-research", { w: 296, h: 56 })!;
    const peer = layout.rects.get("sample-external-research")!;
    expect(at.below).toBe(false);
    expect(at.top + 56).toBeLessThanOrEqual(peer.y - 12);
  });

  it("hangs below the zone on a phone, pointing up at the gate", () => {
    const layout = layoutFlow(model, 390, 0, 300);
    const at = placeAsk(layout, "hub>acme-research", box)!;
    expect(at.below).toBe(true);
    expect(at.top).toBeGreaterThan(layout.zone.y1);
    expect(at.width).toBe(390 - 32);
  });

  it("has nothing to place for a hop that stays inside the zone", () => {
    expect(placeAsk(layoutFlow(model, 1064, 836), "hub>analyst", box)).toBeNull();
  });
});
