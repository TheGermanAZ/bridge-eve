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
