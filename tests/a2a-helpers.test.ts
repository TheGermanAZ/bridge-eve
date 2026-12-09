import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";
import {
  AgentCardError,
  agentCardCandidates,
  buildDynamicToolName,
  normalizeAgentCard,
  normalizeAgentCardEffect,
  parseAgentCard,
  sendA2AMessage,
  sendA2AMessageEffect,
  slugifyPeerName,
} from "../lib/a2a-helpers";
import { V1_CARD, LEGACY_CARD } from "./fixtures";

/** Settles a Promise into its value or its rejection, so `it.effect` tests can assert on either. */
const settle = <A>(promise: () => Promise<A>) => Effect.promise(() => promise().then((value) => ({ value }), (error: unknown) => ({ error })));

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

  it.effect("sends an A2A v1.0 SendMessage with the version header and reads the task artifact", () => Effect.gen(function* () {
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

    const result = yield* Effect.promise(() =>
      sendA2AMessage({
        rpcUrl: "/eve/analyst/v1/a2a",
        origin: "https://mesh.example.com",
        text: "Size the market",
        messageId: "m-1",
        contextId: "ctx-1",
        fetchImpl,
      }),
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://mesh.example.com/eve/analyst/v1/a2a");
    const headers = new Headers(calls[0]!.init.headers);
    expect(headers.get("a2a-version")).toBe("1.0");
    expect(headers.get("content-type")).toBe("application/json");
    expect(JSON.parse(bodyText(calls[0]!.init.body))).toEqual({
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
  }));

  it.effect("falls back to the status message for an input-required task", () => Effect.gen(function* () {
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
    const result = yield* Effect.promise(() => sendA2AMessage({ rpcUrl: "https://peer.example.com/a2a", text: "go", fetchImpl }));
    expect(result.state).toBe("TASK_STATE_INPUT_REQUIRED");
    expect(result.text).toContain("Approve?");
  }));

  it.effect("surfaces JSON-RPC errors with their code", () => Effect.gen(function* () {
    const { fetchImpl } = recordingFetch({ jsonrpc: "2.0", id: 1, error: { code: -32001, message: "TaskNotFoundError" } });
    const outcome = yield* settle(() => sendA2AMessage({ rpcUrl: "https://peer.example.com/a2a", text: "go", fetchImpl }));
    expect(outcome).toMatchObject({ error: { name: "A2ACallError", rpcCode: -32001 } });
  }));

  it.effect("surfaces HTTP failures with their status", () => Effect.gen(function* () {
    const { fetchImpl } = recordingFetch({}, { status: 401 });
    const outcome = yield* settle(() => sendA2AMessage({ rpcUrl: "https://peer.example.com/a2a", text: "go", fetchImpl }));
    expect(outcome).toMatchObject({ error: { status: 401 } });
  }));

  it.effect("refuses a relative endpoint without an origin instead of guessing", () => Effect.gen(function* () {
    const { calls, fetchImpl } = recordingFetch({});
    const outcome = yield* settle(() => sendA2AMessage({ rpcUrl: "/eve/analyst/v1/a2a", text: "go", fetchImpl }));
    expect("error" in outcome && outcome.error).toBeInstanceOf(Error);
    expect(String("error" in outcome && (outcome.error as Error).message)).toMatch(/relative/);
    expect(calls).toHaveLength(0);
  }));
});

/** Request bodies from `FetchHttpClient` arrive as bytes; decode them for assertions. */
function bodyText(body: BodyInit | null | undefined): string {
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  return String(body);
}

// ---------------------------------------------------------------------------------------------
// Effect-native APIs
// ---------------------------------------------------------------------------------------------

describe("normalizeAgentCardEffect", () => {
  it.effect("decodes a v1.0 card through Effect Schema", () =>
    Effect.gen(function* () {
      const card = yield* normalizeAgentCardEffect(V1_CARD, FALLBACK);
      expect(card.url).toBe("https://acme.example.com/eve/v1/a2a");
      expect(card.skills.map((skill) => skill.id)).toEqual(["market-sizing", "competitor-scan"]);
    }),
  );

  it.effect("fails with a tagged AgentCardDecodeError naming the field", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(normalizeAgentCardEffect({ name: "x", skills: {} }, FALLBACK));
      expect(error._tag).toBe("AgentCardDecodeError");
      expect(error.message).toMatch(/skills/);
    }),
  );

  it("keeps the sync facade throwing AgentCardError for existing callers", () => {
    expect(() => normalizeAgentCard(null, FALLBACK)).toThrow(AgentCardError);
    expect(parseAgentCard).toBe(normalizeAgentCard);
  });
});

interface MockCall {
  readonly url: string;
  readonly request: HttpClientRequest.HttpClientRequest;
}

/**
 * An `HttpClient` layer that answers from `respond` (a status + JSON body, or a transport failure)
 * and records every request, so `sendA2AMessageEffect` runs without a network or `fetch`.
 */
function mockHttpClient(respond: (attempt: number) => { status: number; body: unknown } | "transport-error") {
  const calls: MockCall[] = [];
  const client = HttpClient.make((request, url) =>
    Effect.suspend(() => {
      calls.push({ url: url.toString(), request });
      const answer = respond(calls.length);
      if (answer === "transport-error") {
        return Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description: "connection refused" }),
          }),
        );
      }
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify(answer.body), {
            status: answer.status,
            headers: { "content-type": "application/json" },
          }),
        ),
      );
    }),
  );
  return { calls, layer: Layer.succeed(HttpClient.HttpClient, client) };
}

const COMPLETED = {
  jsonrpc: "2.0",
  id: "m-1",
  result: {
    task: { id: "task-9", contextId: "ctx-9", status: { state: "TASK_STATE_COMPLETED" }, artifacts: [{ parts: [{ data: { ok: 1 } }] }] },
  },
};

describe("sendA2AMessageEffect (HttpClient layer)", () => {
  it.effect("sends through the HttpClient in context and decodes the JSON-RPC task", () =>
    Effect.gen(function* () {
      const { calls, layer } = mockHttpClient(() => ({ status: 200, body: COMPLETED }));
      const result = yield* sendA2AMessageEffect({
        rpcUrl: "/eve/v1/a2a",
        origin: "https://peer.example.com",
        text: "hello",
        messageId: "m-1",
        headers: { authorization: "Bearer t" },
      }).pipe(Effect.provide(layer));

      expect(result).toMatchObject({ taskId: "task-9", contextId: "ctx-9", state: "TASK_STATE_COMPLETED", text: '{"ok":1}' });
      expect(calls).toHaveLength(1);
      const [{ url, request }] = calls as [MockCall];
      expect(url).toBe("https://peer.example.com/eve/v1/a2a");
      expect(request.method).toBe("POST");
      expect(request.headers["a2a-version"]).toBe("1.0");
      expect(request.headers.authorization).toBe("Bearer t");
      const body = request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
      expect(JSON.parse(body)).toMatchObject({ method: "SendMessage", id: "m-1", params: { message: { role: "ROLE_USER" } } });
    }),
  );

  it.live("retries a gateway refusal with backoff, reusing the same messageId", () =>
    Effect.gen(function* () {
      const { calls, layer } = mockHttpClient((attempt) => (attempt === 1 ? { status: 503, body: {} } : { status: 200, body: COMPLETED }));
      const result = yield* sendA2AMessageEffect({ rpcUrl: "https://peer.example.com/a2a", text: "go", messageId: "m-1" }).pipe(
        Effect.provide(layer),
      );
      expect(result.state).toBe("TASK_STATE_COMPLETED");
      expect(calls).toHaveLength(2);
      const ids = calls.map(({ request }) =>
        request.body._tag === "Uint8Array" ? JSON.parse(new TextDecoder().decode(request.body.body)).id : undefined,
      );
      expect(ids).toEqual(["m-1", "m-1"]);
    }),
  );

  it.live("gives up after two retries on transport failures with PeerUnreachableError", () =>
    Effect.gen(function* () {
      const { calls, layer } = mockHttpClient(() => "transport-error");
      const error = yield* Effect.flip(
        sendA2AMessageEffect({ rpcUrl: "https://peer.example.com/a2a", text: "go" }).pipe(Effect.provide(layer)),
      );
      expect(error._tag).toBe("PeerUnreachableError");
      expect(calls).toHaveLength(3);
    }),
  );

  it.effect("does not retry a client error and fails with A2ARpcError carrying the status", () =>
    Effect.gen(function* () {
      const { calls, layer } = mockHttpClient(() => ({ status: 401, body: { error: "unauthorized" } }));
      const error = yield* Effect.flip(
        sendA2AMessageEffect({ rpcUrl: "https://peer.example.com/a2a", text: "go" }).pipe(Effect.provide(layer)),
      );
      expect(error).toMatchObject({ _tag: "A2ARpcError", status: 401 });
      expect(calls).toHaveLength(1);
    }),
  );

  it.effect("maps a JSON-RPC error object to A2ARpcError with its code", () =>
    Effect.gen(function* () {
      const { layer } = mockHttpClient(() => ({ status: 200, body: { jsonrpc: "2.0", id: 1, error: { code: -32601, message: "nope" } } }));
      const error = yield* Effect.flip(
        sendA2AMessageEffect({ rpcUrl: "https://peer.example.com/a2a", text: "go" }).pipe(Effect.provide(layer)),
      );
      expect(error).toMatchObject({ _tag: "A2ARpcError", rpcCode: -32601 });
    }),
  );

  it.effect("rejects a relative endpoint before touching the HttpClient", () =>
    Effect.gen(function* () {
      const { calls, layer } = mockHttpClient(() => ({ status: 200, body: COMPLETED }));
      const error = yield* Effect.flip(sendA2AMessageEffect({ rpcUrl: "/eve/v1/a2a", text: "go" }).pipe(Effect.provide(layer)));
      expect(error._tag).toBe("PeerUnreachableError");
      expect(calls).toHaveLength(0);
    }),
  );
});
