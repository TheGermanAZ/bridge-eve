import type { A2AAgentCard, A2AAgentSkill } from "./contracts";

/**
 * Helpers for the A2A v1.0 side of the mesh: naming peers, normalizing Agent Cards, and sending
 * JSON-RPC `SendMessage` calls. Pure functions plus one `fetch` wrapper, so they run in Next.js
 * routes, eve tools, and `"use step"` workflow steps alike.
 */

/** Longest slug the store accepts. Keeps `a2a_<slug>` inside eve's 64-character tool-name limit. */
const MAX_SLUG_LENGTH = 48;
/** eve tool names: ASCII letters, digits, underscores, dashes; at most 64 characters. */
const MAX_TOOL_NAME_LENGTH = 64;
const TOOL_PREFIX = "a2a_";

/** Thrown when a peer's Agent Card can't be normalized. The message says which field failed. */
export class AgentCardError extends Error {
  override readonly name = "AgentCardError";
}

/**
 * Turns a display name or URL host into a URL- and tool-safe slug: lowercase ASCII letters,
 * digits, and single dashes, such as `"Acme Research Bot!"` -> `"acme-research-bot"`.
 */
export function slugifyPeerName(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "") // drop combining marks left by NFKD (é -> e)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, "");
  return slug.length > 0 ? slug : "peer";
}

/**
 * The dynamic tool name the hub exposes for a peer: `a2a_<slug>` restricted to `[a-z0-9_]+`.
 * Dashes become underscores so the name also reads as one identifier in Code Mode programs
 * (`tools.a2a_acme_research`).
 */
export function buildDynamicToolName(slug: string): string {
  const body = slug
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  const name = `${TOOL_PREFIX}${body.length > 0 ? body : "peer"}`;
  return name.slice(0, MAX_TOOL_NAME_LENGTH).replace(/_+$/g, "");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new AgentCardError(`Agent Card field "${key}" must be a string, got ${typeof value}.`);
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** True for absolute http(s) URLs and for same-origin paths such as `/eve/analyst/v1/a2a`. */
function isUsableEndpoint(value: string): boolean {
  if (value.startsWith("/") && !value.startsWith("//")) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Picks the JSON-RPC endpoint. A2A v1.0 cards list `supportedInterfaces[]` with a
 * `protocolBinding`; eve serves only `JSONRPC`. A2A 0.3 cards put it in top-level `url`.
 */
function resolveEndpoint(card: Record<string, unknown>, fallbackUrl: string): string {
  const interfaces = card.supportedInterfaces;
  if (interfaces !== undefined) {
    if (!Array.isArray(interfaces)) {
      throw new AgentCardError(`Agent Card field "supportedInterfaces" must be an array.`);
    }
    const candidates = interfaces.filter(isRecord);
    const jsonRpc =
      candidates.find((entry) => String(entry.protocolBinding ?? "").toUpperCase() === "JSONRPC") ??
      candidates[0];
    if (jsonRpc !== undefined && typeof jsonRpc.url === "string" && jsonRpc.url.trim() !== "") {
      const url = jsonRpc.url.trim();
      if (!isUsableEndpoint(url)) {
        throw new AgentCardError(`Agent Card interface URL "${url}" is not an http(s) URL.`);
      }
      return url;
    }
  }
  const legacy = optionalString(card, "url");
  if (legacy !== undefined) {
    if (!isUsableEndpoint(legacy)) {
      throw new AgentCardError(`Agent Card field "url" ("${legacy}") is not an http(s) URL.`);
    }
    return legacy;
  }
  const fallback = fallbackUrl.trim();
  if (fallback !== "" && isUsableEndpoint(fallback)) return fallback;
  throw new AgentCardError(
    `Agent Card has no JSON-RPC endpoint: expected supportedInterfaces[].url or url, and the fallback "${fallbackUrl}" is not usable.`,
  );
}

function parseSkills(raw: unknown): A2AAgentSkill[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new AgentCardError(`Agent Card field "skills" must be an array.`);
  return raw.map((entry, index) => {
    if (!isRecord(entry)) {
      throw new AgentCardError(`Agent Card skills[${index}] must be an object.`);
    }
    const id = optionalString(entry, "id") ?? optionalString(entry, "name");
    if (id === undefined) {
      throw new AgentCardError(`Agent Card skills[${index}] needs an "id" or "name".`);
    }
    const name = optionalString(entry, "name") ?? id;
    const description = optionalString(entry, "description");
    const tags = Array.isArray(entry.tags)
      ? entry.tags.filter((tag): tag is string => typeof tag === "string" && tag.trim() !== "")
      : [];
    return {
      id,
      name,
      ...(description !== undefined && { description }),
      ...(tags.length > 0 && { tags }),
    };
  });
}

/**
 * Validates and normalizes an A2A Agent Card (v1.0, tolerating 0.3's top-level `url`) into the
 * mesh's {@link A2AAgentCard}. `fallbackUrl` is the JSON-RPC endpoint to use when the card names
 * none. Throws {@link AgentCardError} with the failing field when the card is unusable.
 */
export function parseAgentCard(raw: unknown, fallbackUrl: string): A2AAgentCard {
  if (!isRecord(raw)) {
    throw new AgentCardError(
      `Agent Card must be a JSON object, got ${raw === null ? "null" : Array.isArray(raw) ? "an array" : typeof raw}.`,
    );
  }
  const name = optionalString(raw, "name");
  if (name === undefined) throw new AgentCardError(`Agent Card is missing a non-empty "name".`);
  const description = optionalString(raw, "description");
  const version = optionalString(raw, "version");
  const capabilities = raw.capabilities;
  if (capabilities !== undefined && capabilities !== null && !isRecord(capabilities)) {
    throw new AgentCardError(`Agent Card field "capabilities" must be an object.`);
  }
  return {
    name,
    url: resolveEndpoint(raw, fallbackUrl),
    skills: parseSkills(raw.skills),
    ...(description !== undefined && { description }),
    ...(version !== undefined && { version }),
    ...(isRecord(capabilities) && { capabilities }),
  };
}

/** Well-known discovery path (RFC 8615) every A2A server publishes its card at. */
export const AGENT_CARD_PATH = "/.well-known/agent-card.json";

/**
 * Where to look for a peer's Agent Card, most specific first. A URL that already names a card is
 * used as-is; otherwise the origin's well-known path, then the workspace-mount variant
 * (`/eve/<agent>/.well-known/agent-card.json`) for named eve mounts.
 */
export function agentCardCandidates(url: URL): string[] {
  if (url.pathname.endsWith(".json")) return [url.toString()];
  const candidates = [new URL(AGENT_CARD_PATH, url.origin).toString()];
  const mount = /^\/eve\/([a-z0-9][a-z0-9_-]*)(?:\/|$)/i.exec(url.pathname);
  if (mount !== null && mount[1] !== "v1") {
    candidates.push(new URL(`/eve/${mount[1]}${AGENT_CARD_PATH}`, url.origin).toString());
  }
  return candidates;
}

export interface SendA2AMessageInput {
  /** JSON-RPC endpoint, absolute or relative to `origin`. */
  readonly rpcUrl: string;
  readonly text: string;
  /** Continue an existing A2A context (one durable eve session on an eve peer). */
  readonly contextId?: string;
  /** Resolves a relative `rpcUrl`, such as `/eve/analyst/v1/a2a`. */
  readonly origin?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  readonly messageId?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface SendA2AMessageResult {
  readonly messageId: string;
  readonly taskId?: string;
  readonly contextId?: string;
  /** `TASK_STATE_*`, or `"MESSAGE"` when the peer answered with a bare message. */
  readonly state: string;
  readonly text: string;
  readonly latencyMs: number;
}

/** Thrown for transport, HTTP, and JSON-RPC errors from a peer. */
export class A2ACallError extends Error {
  override readonly name = "A2ACallError";
  constructor(
    message: string,
    readonly status?: number,
    readonly rpcCode?: number,
  ) {
    super(message);
  }
}

function textOfParts(parts: unknown): string[] {
  if (!Array.isArray(parts)) return [];
  return parts.flatMap((part) => {
    if (!isRecord(part)) return [];
    if (typeof part.text === "string") return [part.text];
    if (part.data !== undefined) return [JSON.stringify(part.data)];
    return [];
  });
}

/** Pulls readable text out of a `SendMessage` result: artifacts first, then the status message. */
export function extractA2AText(result: unknown): string {
  if (!isRecord(result)) return "";
  const task = isRecord(result.task) ? result.task : undefined;
  if (task !== undefined) {
    const artifacts = Array.isArray(task.artifacts) ? task.artifacts.filter(isRecord) : [];
    const artifactText = artifacts.flatMap((artifact) => textOfParts(artifact.parts));
    if (artifactText.length > 0) return artifactText.join("\n");
    const status = isRecord(task.status) ? task.status : undefined;
    const message = status !== undefined && isRecord(status.message) ? status.message : undefined;
    if (message !== undefined) return textOfParts(message.parts).join("\n");
    return "";
  }
  const message = isRecord(result.message) ? result.message : undefined;
  return message !== undefined ? textOfParts(message.parts).join("\n") : "";
}

/**
 * Sends one A2A v1.0 JSON-RPC `SendMessage` and waits for the blocking response. eve peers return
 * a terminal or interrupted task, or a working task once their `maxBlockingMs` passes.
 */
export async function sendA2AMessage(input: SendA2AMessageInput): Promise<SendA2AMessageResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const endpoint = input.origin ? new URL(input.rpcUrl, input.origin).toString() : input.rpcUrl;
  if (!/^https?:\/\//i.test(endpoint)) {
    throw new A2ACallError(`A2A endpoint "${endpoint}" is relative; pass an origin to resolve it.`);
  }
  const messageId = input.messageId ?? crypto.randomUUID();
  const body = {
    jsonrpc: "2.0",
    id: messageId,
    method: "SendMessage",
    params: {
      message: {
        messageId,
        role: "ROLE_USER",
        parts: [{ text: input.text }],
        ...(input.contextId !== undefined && { contextId: input.contextId }),
      },
    },
  };
  const started = performance.now();
  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "a2a-version": "1.0",
        accept: "application/json",
        ...input.headers,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(input.timeoutMs ?? 30_000),
    });
  } catch (error) {
    throw new A2ACallError(
      `A2A request to ${endpoint} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const latencyMs = Math.round(performance.now() - started);
  const payload: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    throw new A2ACallError(`A2A peer ${endpoint} answered HTTP ${response.status}.`, response.status);
  }
  if (!isRecord(payload)) {
    throw new A2ACallError(`A2A peer ${endpoint} returned a non-JSON-RPC body.`, response.status);
  }
  if (isRecord(payload.error)) {
    const code = typeof payload.error.code === "number" ? payload.error.code : undefined;
    const message = typeof payload.error.message === "string" ? payload.error.message : "unknown";
    throw new A2ACallError(`A2A peer error ${code ?? ""}: ${message}`.trim(), response.status, code);
  }
  const result = payload.result;
  const task = isRecord(result) && isRecord(result.task) ? result.task : undefined;
  const status = task !== undefined && isRecord(task.status) ? task.status : undefined;
  return {
    messageId,
    latencyMs,
    text: extractA2AText(result),
    state: typeof status?.state === "string" ? status.state : "MESSAGE",
    ...(typeof task?.id === "string" && { taskId: task.id }),
    ...(typeof task?.contextId === "string" && { contextId: task.contextId }),
  };
}

/**
 * Outbound bearer for a peer, read from `BRIDGE_A2A_TOKEN_<SLUG>` (slug uppercased, dashes as
 * underscores). Tokens stay in the environment; the mesh store never holds credentials.
 */
export function peerAuthHeaders(slug: string): Record<string, string> {
  const key = `BRIDGE_A2A_TOKEN_${slug.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
  const token = process.env[key];
  return token ? { authorization: `Bearer ${token}` } : {};
}
