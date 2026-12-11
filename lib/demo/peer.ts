/**
 * A small external A2A v1.0 peer for the offline demo, as a web-standard `Request -> Response`
 * handler. `scripts/demo.ts` serves it on its own port (another origin than the hub, as a real
 * external peer would be), so registration probes a real Agent Card and an approved hand-off
 * sends a real JSON-RPC `SendMessage` over HTTP.
 *
 * Two personas share the server:
 *
 * - `/` : Northwind FX Risk Desk, card at the spec's `/.well-known/agent-card.json`, JSON-RPC at `/a2a`.
 * - `/research/` : Contoso Market Research, card at `/research/agent-card.json`, JSON-RPC at
 *   `/research/a2a`. The walkthrough registers and removes this one from the studio.
 *
 * Replies are deterministic functions of the message text. No model, no network.
 */

export interface DemoPersona {
  readonly id: "fx" | "research";
  /** Path prefix on the peer server: "" or "/research". */
  readonly prefix: string;
  readonly cardPath: string;
  readonly rpcPath: string;
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly skills: readonly { id: string; name: string; description: string; tags: readonly string[] }[];
  readonly reply: (text: string) => string;
}

export const A2A_VERSION = "1.0";

/** JSON-RPC error codes: the standard ones and A2A v1.0's. */
const RPC = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  taskNotFound: -32001,
  versionNotSupported: -32009,
} as const;

/** The first amount in the text of 1,000 or more, such as "1,250,000" or "EUR 480000". */
export function firstAmount(text: string): number | undefined {
  for (const match of text.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    const value = Number(match[0].replace(/,/g, ""));
    if (Number.isFinite(value) && value >= 1_000) return value;
  }
  return undefined;
}

function currencyOf(text: string): string {
  return /\bUSD\b|\$/.test(text) && !/\bEUR\b|€/.test(text) ? "USD" : "EUR";
}

function money(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

/** Short stable reference for a message, so the same request always gets the same quote id. */
export function quoteRef(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0").slice(0, 6).toUpperCase();
}

/** Hedge ratio, forward rate, and residual monthly VaR the FX desk quotes. */
export const FX_DESK = { hedgeRatio: 0.6, forwardRate: 1.0842, annualVol: 0.082, z95: 1.645 } as const;

export function fxDeskReply(text: string): string {
  const amount = firstAmount(text);
  const ccy = currencyOf(text);
  const ref = `NW-${quoteRef(text)}`;
  if (amount === undefined) {
    return `Northwind FX Risk Desk (${ref}): send the exposure amount and currency, for example "EUR 1,250,000 receivable in 3 months", and we will quote a hedge.`;
  }
  const hedged = amount * FX_DESK.hedgeRatio;
  const residual = amount - hedged;
  const monthlyVaR = residual * FX_DESK.z95 * (FX_DESK.annualVol / Math.sqrt(12));
  return [
    `Northwind FX Risk Desk quote ${ref}: hedge ${Math.round(FX_DESK.hedgeRatio * 100)}% of the ${ccy} ${money(amount)} exposure`,
    `(${ccy} ${money(hedged)}) with 3-month forwards at ${FX_DESK.forwardRate.toFixed(4)}.`,
    `Residual unhedged ${ccy} ${money(residual)} carries a 1-month VaR(95%) of about ${ccy} ${money(Math.round(monthlyVaR / 10) * 10)}.`,
  ].join(" ");
}

export function researchReply(text: string): string {
  const topic = text.replace(/\s+/g, " ").trim().slice(0, 80) || "your topic";
  return `Contoso Market Research (ref CR-${quoteRef(text)}): three public sources agree that demand for "${topic}" grew 6-9% year on year; no single vendor holds more than 22% share.`;
}

export const DEMO_PERSONAS: readonly DemoPersona[] = [
  {
    id: "fx",
    prefix: "",
    cardPath: "/.well-known/agent-card.json",
    rpcPath: "/a2a",
    name: "Northwind FX Risk Desk",
    description: "[DEMO] Local A2A v1.0 peer started by `pnpm demo`. Prices currency exposure for cross-border deals.",
    version: "1.4.0-demo",
    skills: [
      {
        id: "fx-exposure",
        name: "FX exposure",
        description: "Hedge ratio, forward rate, and residual VaR for a currency exposure.",
        tags: ["fx", "currency", "hedging", "risk"],
      },
    ],
    reply: fxDeskReply,
  },
  {
    id: "research",
    prefix: "/research",
    cardPath: "/research/agent-card.json",
    rpcPath: "/research/a2a",
    name: "Contoso Market Research",
    description: "[DEMO] Second local A2A v1.0 peer for the registry walkthrough. Summarizes public market data.",
    version: "0.9.0-demo",
    skills: [
      {
        id: "market-scan",
        name: "Market scan",
        description: "Summarize public market-size and share data for a topic.",
        tags: ["research", "market"],
      },
    ],
    reply: researchReply,
  },
];

/** The A2A v1.0 Agent Card a persona serves, with absolute URLs on `origin`. */
export function demoAgentCard(persona: DemoPersona, origin: string) {
  return {
    name: persona.name,
    description: persona.description,
    version: persona.version,
    supportedInterfaces: [{ url: `${origin}${persona.rpcPath}`, protocolBinding: "JSONRPC", protocolVersion: A2A_VERSION }],
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/plain"],
    skills: persona.skills,
  };
}

export interface DemoPeerEvent {
  readonly persona: DemoPersona["id"];
  readonly method: string;
  readonly messageChars: number;
  readonly taskId?: string;
}

interface StoredTask {
  readonly id: string;
  readonly contextId: string;
  readonly status: { readonly state: string; readonly timestamp: string };
  readonly artifacts: readonly { artifactId: string; name: string; parts: readonly { text: string }[] }[];
}

const MAX_TASKS = 200;

function rpcError(id: unknown, code: number, message: string, status = 200): Response {
  return Response.json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } }, { status });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageText(message: Record<string, unknown>): string {
  const parts = Array.isArray(message.parts) ? message.parts : [];
  return parts
    .map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : ""))
    .filter((text) => text !== "")
    .join("\n");
}

/**
 * Builds the demo peer's request handler. `origin` is where the server is reachable (its cards
 * advertise absolute JSON-RPC URLs on it); `onEvent` sees every JSON-RPC call, for logging.
 */
export function createDemoPeerHandler(options: {
  readonly origin: string;
  readonly onEvent?: (event: DemoPeerEvent) => void;
  readonly now?: () => Date;
  readonly newId?: () => string;
}): (request: Request) => Promise<Response> {
  const origin = options.origin.replace(/\/+$/, "");
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? (() => crypto.randomUUID());
  const tasks = new Map<string, StoredTask>();

  return async (request) => {
    const { pathname } = new URL(request.url);

    if (pathname === "/health") return Response.json({ ok: true, personas: DEMO_PERSONAS.map((p) => p.id) });

    const cardPersona = DEMO_PERSONAS.find((p) => p.cardPath === pathname);
    if (cardPersona) {
      if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { allow: "GET" } });
      return Response.json(demoAgentCard(cardPersona, origin), { headers: { "cache-control": "no-store" } });
    }

    const persona = DEMO_PERSONAS.find((p) => p.rpcPath === pathname);
    if (!persona) return Response.json({ error: "not found" }, { status: 404 });
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return rpcError(null, RPC.parse, "Parse error: the body is not JSON.");
    }
    if (!isRecord(body) || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
      return rpcError(isRecord(body) ? body.id : null, RPC.invalidRequest, "Invalid JSON-RPC 2.0 request.");
    }
    const { id, method } = body;
    const version = request.headers.get("a2a-version");
    if (version !== A2A_VERSION) {
      return rpcError(id, RPC.versionNotSupported, `This peer speaks A2A ${A2A_VERSION}; send the A2A-Version: ${A2A_VERSION} header.`);
    }
    const params = isRecord(body.params) ? body.params : {};

    if (method === "SendMessage") {
      const message = isRecord(params.message) ? params.message : undefined;
      const text = message ? messageText(message) : "";
      if (!message || text === "") return rpcError(id, RPC.invalidParams, "params.message needs at least one text part.");
      const contextId = typeof message.contextId === "string" && message.contextId !== "" ? message.contextId : newId();
      const task: StoredTask = {
        id: newId(),
        contextId,
        status: { state: "TASK_STATE_COMPLETED", timestamp: now().toISOString() },
        artifacts: [{ artifactId: newId(), name: `${persona.id}-answer`, parts: [{ text: persona.reply(text) }] }],
      };
      tasks.set(task.id, task);
      if (tasks.size > MAX_TASKS) tasks.delete(tasks.keys().next().value!);
      options.onEvent?.({ persona: persona.id, method, messageChars: text.length, taskId: task.id });
      return Response.json({ jsonrpc: "2.0", id, result: { task } });
    }

    if (method === "GetTask") {
      options.onEvent?.({ persona: persona.id, method, messageChars: 0 });
      const task = typeof params.id === "string" ? tasks.get(params.id) : undefined;
      return task ? Response.json({ jsonrpc: "2.0", id, result: task }) : rpcError(id, RPC.taskNotFound, "Task not found.");
    }

    return rpcError(id, RPC.methodNotFound, `Method "${method}" is not supported by this demo peer.`);
  };
}
