import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import {
  BRIDGE_ROUTES,
  EnvelopesResponseSchema,
  MeshTopologySchema,
  PeersResponseSchema,
  ProtocolEnvelopeSchema,
  RegisterPeerRequestSchema,
  RegisteredPeerSchema,
} from "../lib/contracts";
import { toEveSchema } from "../lib/effect-schema";
import { seedPeers, sampleEnvelopes } from "../lib/mesh-store";
import { makeEnvelope, makePeer } from "./fixtures";

const ROOT = join(import.meta.dirname, "..");

describe("BRIDGE_ROUTES", () => {
  it("mounts every route under its workspace agent's /eve/<name>/v1 prefix", () => {
    for (const [key, route] of Object.entries(BRIDGE_ROUTES)) {
      const agent = key.startsWith("hub") ? "hub" : key.startsWith("analyst") ? "analyst" : "verifier";
      expect(route, key).toMatch(new RegExp(`^/eve/${agent}/v1/`));
    }
  });

  it("has no duplicate routes", () => {
    const routes = Object.values(BRIDGE_ROUTES);
    expect(new Set(routes).size).toBe(routes.length);
  });
});

describe("client configs in docs/", () => {
  it("Zed launches the hub over ACP from the workspace root", () => {
    const config = JSON.parse(readFileSync(join(ROOT, "docs/zed-acp-config.json"), "utf8"));
    const local = config.agent_servers["bridge-eve-hub"];
    expect(local).toMatchObject({ type: "custom", command: "pnpm" });
    expect(local.args).toEqual(["exec", "eve", "acp", "--agent", "hub"]);
  });

  it("MCP clients target the hub's Streamable HTTP route", () => {
    const config = JSON.parse(readFileSync(join(ROOT, "docs/mcp-client-config.json"), "utf8"));
    for (const server of Object.values<{ type: string; url: string }>(config.mcpServers)) {
      expect(server.type).toBe("http");
      expect(new URL(server.url).pathname).toBe(BRIDGE_ROUTES.hubMcp);
    }
  });
});

describe("Effect Schema contracts", () => {
  it.effect("decodes fixtures, seeds, and samples without changing them", () =>
    Effect.gen(function* () {
      const peer = makePeer("acme-research");
      expect(yield* Schema.decodeUnknownEffect(RegisteredPeerSchema)(peer)).toEqual(peer);
      const envelope = makeEnvelope({ payloadPreview: { tool: "x" }, isSample: false });
      expect(yield* Schema.decodeUnknownEffect(ProtocolEnvelopeSchema)(envelope)).toEqual(envelope);
      const peers = { storageBackend: "local", peers: seedPeers(0) };
      expect(yield* Schema.decodeUnknownEffect(PeersResponseSchema)(peers)).toEqual(peers);
      const envelopes = { storageBackend: "vercel-blob", envelopes: sampleEnvelopes(0) };
      expect(yield* Schema.decodeUnknownEffect(EnvelopesResponseSchema)(envelopes)).toEqual(envelopes);
    }),
  );

  it.effect("rejects payloads outside the contract with a SchemaError", () =>
    Effect.gen(function* () {
      const badProtocol = yield* Effect.flip(Schema.decodeUnknownEffect(ProtocolEnvelopeSchema)(makeEnvelope({ protocol: "smtp" as never })));
      expect(badProtocol._tag).toBe("SchemaError");
      const badTopology = yield* Effect.flip(
        Schema.decodeUnknownEffect(MeshTopologySchema)({ storageBackend: "s3", updatedAt: "", nodes: [], edges: [], peers: [] }),
      );
      expect(badTopology.message).toMatch(/storageBackend/);
      const infiniteLatency = Schema.decodeUnknownOption(ProtocolEnvelopeSchema)(makeEnvelope({ latencyMs: Infinity }));
      expect(infiniteLatency._tag).toBe("None");
    }),
  );

  it("bridges to Standard Schema + Standard JSON Schema for eve tools", async () => {
    const schema = toEveSchema(RegisterPeerRequestSchema);
    expect(schema["~standard"].vendor).toBe("effect");
    const jsonSchema = schema["~standard"].jsonSchema.input({ target: "draft-07" });
    expect(jsonSchema).toMatchObject({ type: "object", required: ["url"], properties: { url: { type: "string" } } });
    expect(await schema["~standard"].validate({ url: "https://peer.example.com" })).toEqual({
      value: { url: "https://peer.example.com" },
    });
    const failure = await schema["~standard"].validate({ slug: 7 });
    expect(failure.issues?.length ?? 0).toBeGreaterThan(0);
  });

  it("emits plain JSON Schema numbers (no Infinity/null unions) for Finite fields", () => {
    const jsonSchema = toEveSchema(ProtocolEnvelopeSchema)["~standard"].jsonSchema.input({ target: "draft-07" }) as {
      properties: Record<string, unknown>;
    };
    expect(jsonSchema.properties.latencyMs).toEqual({ type: "number" });
  });
});
