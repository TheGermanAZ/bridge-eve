import { describe, expect, it } from "@effect/vitest";
import { hubModelLabel } from "../app/_components/mesh-graph";
import { anthropicModelId, directModel, modelBackend } from "../lib/models";

const KEY = "test-placeholder";

describe("model backend selection", () => {
  it("prefers the offline script, then AI Gateway, then Anthropic, and defaults to AI Gateway", () => {
    expect(modelBackend({ BRIDGE_MOCK_MODEL: "1", AI_GATEWAY_API_KEY: KEY, ANTHROPIC_API_KEY: KEY })).toBe("offline-demo");
    expect(modelBackend({ AI_GATEWAY_API_KEY: KEY, ANTHROPIC_API_KEY: KEY })).toBe("gateway");
    expect(modelBackend({ VERCEL_OIDC_TOKEN: KEY, ANTHROPIC_API_KEY: KEY })).toBe("gateway");
    expect(modelBackend({ ANTHROPIC_API_KEY: KEY })).toBe("anthropic");
    expect(modelBackend({ ANTHROPIC_API_KEY: KEY, AI_GATEWAY_API_KEY: " " })).toBe("anthropic");
    expect(modelBackend({})).toBe("gateway");
  });

  it("puts the hub on Opus and the specialists on Sonnet, each overridable", () => {
    expect(anthropicModelId("hub", {})).toBe("claude-opus-5-5");
    expect(anthropicModelId("analyst", {})).toBe("claude-sonnet-5-5");
    expect(anthropicModelId("verifier", {})).toBe("claude-sonnet-5-5");
    expect(anthropicModelId("verifier", { BRIDGE_ANTHROPIC_VERIFIER_MODEL: " claude-opus-5-5 " })).toBe("claude-opus-5-5");
    expect(anthropicModelId("hub", { BRIDGE_ANTHROPIC_HUB_MODEL: "" })).toBe("claude-opus-5-5");
  });

  it("builds a direct Anthropic model only on the Anthropic backend", () => {
    const hub = directModel("hub", { ANTHROPIC_API_KEY: KEY }) as { provider: string; modelId: string };
    expect(hub.provider).toMatch(/^anthropic/);
    expect(hub.modelId).toBe("claude-opus-5-5");
    expect(directModel("analyst", { AI_GATEWAY_API_KEY: KEY, ANTHROPIC_API_KEY: KEY })).toBeUndefined();
    expect(directModel("analyst", {})).toBeUndefined();
    const mock = directModel("verifier", { BRIDGE_MOCK_MODEL: "1" }) as { provider: string };
    expect(mock.provider).toBe("bridge-eve-demo");
  });

  it("labels the hub node with the model it runs on", () => {
    expect(hubModelLabel({ hubModel: "anthropic", hubModelId: "claude-opus-5-5" })).toBe("claude-opus-5-5 via Anthropic API");
    expect(hubModelLabel({ hubModel: "offline-demo" })).toBe("offline demo model");
    expect(hubModelLabel({})).toBe("auto() via AI Gateway");
    expect(hubModelLabel(null)).toBe("auto() via AI Gateway");
  });
});
