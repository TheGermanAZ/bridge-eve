import { describe, expect, it } from "vitest";
import {
  agentCardCandidates,
  buildDynamicToolName,
  parseAgentCard,
  sendA2AMessage,
  slugifyPeerName,
} from "../lib/a2a-helpers";
import { V1_CARD, LEGACY_CARD } from "./fixtures";

const FALLBACK = "https://fallback.example.com/a2a";
const TOOL_NAME = /^[a-z0-9_]+$/;

describe("slugifyPeerName", () => {
  it.each([
    ["Acme Research Bot!", "acme-research-bot"],
    ["  Pricing   Oracle  ", "pricing-oracle"],
    ["Café Analyst", "cafe-analyst"],
    ["agents.example.com", "agents-example-com"],
    ["UPPER_snake_Case", "upper-snake-case"],
  ])("%j -> %j", (input, expected) => {
    expect(slugifyPeerName(input)).toBe(expected);
  });

  it("is idempotent, so a stored slug re-slugifies to itself", () => {
    for (const name of ["Acme Research Bot!", "Café Analyst", "x--y__z"]) {
      const once = slugifyPeerName(name);
      expect(slugifyPeerName(once)).toBe(once);
    }
  });

  it("never returns an empty slug", () => {
    expect(slugifyPeerName("!!!")).not.toBe("");
    expect(slugifyPeerName("")).not.toBe("");
    expect(slugifyPeerName("日本語")).toMatch(/^[a-z0-9-]+$/);
  });

  it("bounds length and leaves no trailing dash after truncation", () => {
    const slug = slugifyPeerName(`${"very long agent name ".repeat(10)}end`);
    expect(slug.length).toBeLessThanOrEqual(48);
    expect(slug).not.toMatch(/-$/);
  });
});

describe("buildDynamicToolName", () => {
  it("prefixes a2a_ and turns dashes into underscores", () => {
    expect(buildDynamicToolName("acme-research-bot")).toBe("a2a_acme_research_bot");
  });

  it("only emits [a-z0-9_] and stays within the 64-character tool-name limit", () => {
    const inputs = ["acme", "Weird--Slug!!", "-leading-and-trailing-", "a".repeat(200), ""];
    for (const input of inputs) {
      const name = buildDynamicToolName(input);
      expect(name).toMatch(TOOL_NAME);
      expect(name.startsWith("a2a_")).toBe(true);
      expect(name.length).toBeLessThanOrEqual(64);
      expect(name).not.toMatch(/_$/);
    }
  });

  it("composes with slugifyPeerName for any display name", () => {
    const name = buildDynamicToolName(slugifyPeerName("Partner: FX Risk Desk (EU)"));
    expect(name).toBe("a2a_partner_fx_risk_desk_eu");
  });

  it("maps distinct peers to distinct tools", () => {
    const names = ["Acme Research", "Acme Risk", "Beta Research"].map((peer) =>
      buildDynamicToolName(slugifyPeerName(peer)),
    );
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("parseAgentCard", () => {
  it("normalizes an A2A v1.0 card and picks the JSONRPC interface", () => {
    const card = parseAgentCard(V1_CARD, FALLBACK);
    expect(card.name).toBe("Acme Research Bot");
    expect(card.description).toBe("Market research specialist");
    expect(card.version).toBe("2.1.0");
    expect(card.url).toBe("https://acme.example.com/eve/v1/a2a");
    expect(card.capabilities).toEqual({ streaming: true, pushNotifications: false });
    expect(card.skills).toEqual([
      { id: "market-sizing", name: "Market sizing", description: "TAM/SAM/SOM estimates", tags: ["finance", "research"] },
      { id: "competitor-scan", name: "Competitor scan" },
    ]);
  });

  it("accepts a 0.3-style card with a top-level url", () => {
    const card = parseAgentCard(LEGACY_CARD, FALLBACK);
    expect(card.url).toBe("https://legacy.example.com/rpc");
    expect(card.skills).toEqual([]);
  });

  it("uses the fallback URL when the card names no endpoint", () => {
    const card = parseAgentCard({ name: "Bare", skills: [] }, FALLBACK);
    expect(card.url).toBe(FALLBACK);
  });

  it("keeps same-origin relative endpoints used by workspace peers", () => {
    const card = parseAgentCard(
      { name: "analyst", supportedInterfaces: [{ url: "/eve/analyst/v1/a2a", protocolBinding: "JSONRPC" }] },
      FALLBACK,
    );
    expect(card.url).toBe("/eve/analyst/v1/a2a");
  });

  it("trims strings and fills a skill name from its id", () => {
    const card = parseAgentCard({ name: "  Spaced  ", skills: [{ id: "only-id" }] }, FALLBACK);
    expect(card.name).toBe("Spaced");
    expect(card.skills).toEqual([{ id: "only-id", name: "only-id" }]);
  });

  it.each([
    ["null", null, /JSON object/],
    ["an array", [V1_CARD], /JSON object/],
    ["a string", "card", /JSON object/],
    ["a card without name", { skills: [] }, /name/],
    ["a blank name", { name: "   " }, /name/],
    ["a numeric name", { name: 42 }, /name.*string/],
    ["skills that are not an array", { name: "x", skills: {} }, /skills/],
    ["a skill without id or name", { name: "x", skills: [{ description: "?" }] }, /skills\[0\]/],
    ["capabilities that are not an object", { name: "x", capabilities: "all" }, /capabilities/],
    ["supportedInterfaces that are not an array", { name: "x", supportedInterfaces: "jsonrpc" }, /supportedInterfaces/],
    ["a non-http interface URL", { name: "x", supportedInterfaces: [{ url: "ftp://x/a2a" }] }, /http/],
  ])("rejects %s with a descriptive error", (_label, raw, message) => {
    expect(() => parseAgentCard(raw, FALLBACK)).toThrow(message);
  });

  it("rejects a card with no endpoint and an unusable fallback", () => {
    expect(() => parseAgentCard({ name: "x" }, "not a url")).toThrow(/endpoint/);
  });
});

describe("agentCardCandidates", () => {
  it("probes the well-known path, then the named eve mount", () => {
    expect(agentCardCandidates(new URL("https://mesh.example.com/eve/analyst/v1/a2a"))).toEqual([
      "https://mesh.example.com/.well-known/agent-card.json",
      "https://mesh.example.com/eve/analyst/.well-known/agent-card.json",
    ]);
  });

  it("does not treat the unnamed /eve/v1 mount as an agent name", () => {
    expect(agentCardCandidates(new URL("https://solo.example.com/eve/v1/a2a"))).toEqual([
      "https://solo.example.com/.well-known/agent-card.json",
    ]);
  });

  it("uses an explicit card URL as-is", () => {
    const url = "https://peer.example.com/cards/research.json";
    expect(agentCardCandidates(new URL(url))).toEqual([url]);
  });
});

describe("sendA2AMessage (JSON-RPC envelope)", () => {
  function recordingFetch(result: unknown, init: { status?: number } = {}) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: string | URL | Request, requestInit?: RequestInit) => {
      calls.push({ url: String(url), init: requestInit ?? {} });
      return new Response(JSON.stringify(result), {
        status: init.status ?? 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    return { calls, fetchImpl };
  }

  it("sends an A2A v1.0 SendMessage with the version header and reads the task artifact", async () => {
    const { calls, fetchImpl } = recordingFetch({
      jsonrpc: "2.0",
      id: "m-1",
      result: {
        task: {
          id: "task-1",
          contextId: "ctx-1",
          status: { state: "TASK_STATE_COMPLETED" },
          artifacts: [{ parts: [{ text: "TAM is $4.2B" }] }],
        },
      },
    });

    const result = await sendA2AMessage({
      rpcUrl: "/eve/analyst/v1/a2a",
      origin: "https://mesh.example.com",
      text: "Size the market",
      messageId: "m-1",
      contextId: "ctx-1",
      fetchImpl,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://mesh.example.com/eve/analyst/v1/a2a");
    const headers = new Headers(calls[0]!.init.headers);
    expect(headers.get("a2a-version")).toBe("1.0");
    expect(headers.get("content-type")).toBe("application/json");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      jsonrpc: "2.0",
      id: "m-1",
      method: "SendMessage",
      params: {
        message: { messageId: "m-1", role: "ROLE_USER", parts: [{ text: "Size the market" }], contextId: "ctx-1" },
      },
    });
    expect(result).toMatchObject({
      messageId: "m-1",
      taskId: "task-1",
      contextId: "ctx-1",
      state: "TASK_STATE_COMPLETED",
      text: "TAM is $4.2B",
    });
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("falls back to the status message for an input-required task", async () => {
    const { fetchImpl } = recordingFetch({
      jsonrpc: "2.0",
      id: 1,
      result: {
        task: {
          id: "t",
          status: { state: "TASK_STATE_INPUT_REQUIRED", message: { parts: [{ text: "Approve? 1. Yes 2. No" }] } },
        },
      },
    });
    const result = await sendA2AMessage({ rpcUrl: "https://peer.example.com/a2a", text: "go", fetchImpl });
    expect(result.state).toBe("TASK_STATE_INPUT_REQUIRED");
    expect(result.text).toContain("Approve?");
  });

  it("surfaces JSON-RPC errors with their code", async () => {
    const { fetchImpl } = recordingFetch({ jsonrpc: "2.0", id: 1, error: { code: -32001, message: "TaskNotFoundError" } });
    await expect(sendA2AMessage({ rpcUrl: "https://peer.example.com/a2a", text: "go", fetchImpl })).rejects.toMatchObject({
      name: "A2ACallError",
      rpcCode: -32001,
    });
  });

  it("surfaces HTTP failures with their status", async () => {
    const { fetchImpl } = recordingFetch({}, { status: 401 });
    await expect(sendA2AMessage({ rpcUrl: "https://peer.example.com/a2a", text: "go", fetchImpl })).rejects.toMatchObject({
      status: 401,
    });
  });

  it("refuses a relative endpoint without an origin instead of guessing", async () => {
    const { calls, fetchImpl } = recordingFetch({});
    await expect(sendA2AMessage({ rpcUrl: "/eve/analyst/v1/a2a", text: "go", fetchImpl })).rejects.toThrow(/relative/);
    expect(calls).toHaveLength(0);
  });
});
