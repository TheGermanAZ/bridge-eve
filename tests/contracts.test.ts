import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BRIDGE_ROUTES } from "../lib/contracts";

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
