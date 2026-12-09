import { Effect, Exit, Match, Option, Result, Schedule, Schema, SchemaIssue } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { A2AAgentCardSchema, type A2AAgentCard, type A2AAgentSkill } from "./contracts";
import { A2ARpcError, AgentCardDecodeError, PeerUnreachableError, type A2ASendError } from "./errors";

/**
 * Helpers for the A2A v1.0 side of the mesh: naming peers, normalizing Agent Cards with Effect
 * `Schema`, and sending JSON-RPC `SendMessage` calls through `effect/http`'s `HttpClient`.
 *
 * No `node:*` imports: these run in Next.js routes, eve tools, `"use step"` workflow steps, and
 * the browser alike. Each Effect program has a Promise facade for callers that aren't Effect code.
 */

/** Longest slug the store accepts. Keeps `a2a_<slug>` inside eve's 64-character tool-name limit. */
const MAX_SLUG_LENGTH = 48;
/** eve tool names: ASCII letters, digits, underscores, dashes; at most 64 characters. */
const MAX_TOOL_NAME_LENGTH = 64;
const TOOL_PREFIX = "a2a_";

/**
 * Thrown by the sync and Promise facades when a peer's Agent Card can't be normalized. The message
 * says which field failed. Effect callers get the tagged {@link AgentCardDecodeError} instead.
 */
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

function describeType(value: unknown): string {
  return value === null ? "null" : Array.isArray(value) ? "an array" : typeof value;
}

// ---------------------------------------------------------------------------------------------
// Agent Card wire schemas (A2A v1.0, tolerating 0.3's top-level `url`)
// ---------------------------------------------------------------------------------------------

/** A string field that may be absent or `null`; blank strings normalize to absent. */
const OptionalText = Schema.optionalKey(Schema.NullOr(Schema.String));

/** One `skills[]` entry as peers publish it. Unknown keys are ignored. */
export const A2AWireSkillSchema = Schema.Struct({
  id: OptionalText,
  name: OptionalText,
  description: OptionalText,
  tags: Schema.optionalKey(Schema.Unknown),
});

/** One A2A v1.0 `supportedInterfaces[]` entry. */
export const A2AWireInterfaceSchema = Schema.Struct({
  url: Schema.String,
  protocolBinding: Schema.optionalKey(Schema.Unknown),
  protocolVersion: Schema.optionalKey(Schema.Unknown),
});

/**
 * The raw Agent Card as served at `/.well-known/agent-card.json`. Structural only: entries of
 * `skills` and `supportedInterfaces` are checked one by one so errors can name their index.
 */
export const A2AWireAgentCardSchema = Schema.Struct({
  name: OptionalText,
  description: OptionalText,
  version: OptionalText,
  /** A2A 0.3: the JSON-RPC endpoint. */
  url: OptionalText,
  /** A2A v1.0: one entry per protocol binding. */
  supportedInterfaces: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  skills: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Unknown))),
  capabilities: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
});

const EXPECTED_BY_FIELD: Readonly<Record<string, string>> = {
  supportedInterfaces: "an array",
  skills: "an array",
  capabilities: "an object",
};

const formatIssue = SchemaIssue.makeFormatterStandardSchemaV1();

/** Turns the first Schema issue into the descriptive, field-naming message the API returns. */
function cardIssueMessage(error: Schema.SchemaError, raw: Record<string, unknown>, prefix: string): string {
  const [first] = formatIssue(error.issue).issues;
  const key = first?.path?.[0];
  if (typeof key !== "string") return `${prefix}: ${first?.message ?? "invalid"}.`;
  const expected = EXPECTED_BY_FIELD[key] ?? "a string";
  return `${prefix === "Agent Card" ? `Agent Card field "${key}"` : `${prefix}.${key}`} must be ${expected}, got ${describeType(raw[key])}.`;
}

function decodeWith<S extends Schema.Codec<any, any, never, never>>(
  schema: S,
  raw: Record<string, unknown>,
  prefix: string,
): Effect.Effect<S["Type"], AgentCardDecodeError> {
  return Schema.decodeUnknownEffect(schema)(raw).pipe(
    Effect.mapError((error) => new AgentCardDecodeError({ message: cardIssueMessage(error, raw, prefix) })),
  );
}

function clean(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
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

const isWireInterface = Schema.is(A2AWireInterfaceSchema);

const cardError = (message: string) => Effect.fail(new AgentCardDecodeError({ message }));

/**
 * Picks the JSON-RPC endpoint. A2A v1.0 cards list `supportedInterfaces[]` with a
 * `protocolBinding`; eve serves only `JSONRPC`. A2A 0.3 cards put it in top-level `url`.
 */
function resolveEndpoint(
  card: typeof A2AWireAgentCardSchema.Type,
  fallbackUrl: string,
): Effect.Effect<string, AgentCardDecodeError> {
  const candidates = (card.supportedInterfaces ?? []).filter(isWireInterface);
  const jsonRpc =
    candidates.find((entry) => String(entry.protocolBinding ?? "").toUpperCase() === "JSONRPC") ?? candidates[0];
  const fromInterface = clean(jsonRpc?.url);
  if (fromInterface !== undefined) {
    return isUsableEndpoint(fromInterface)
      ? Effect.succeed(fromInterface)
      : cardError(`Agent Card interface URL "${fromInterface}" is not an http(s) URL.`);
  }
  const legacy = clean(card.url);
  if (legacy !== undefined) {
    return isUsableEndpoint(legacy)
      ? Effect.succeed(legacy)
      : cardError(`Agent Card field "url" ("${legacy}") is not an http(s) URL.`);
  }
  const fallback = fallbackUrl.trim();
  if (fallback !== "" && isUsableEndpoint(fallback)) return Effect.succeed(fallback);
  return cardError(
    `Agent Card has no JSON-RPC endpoint: expected supportedInterfaces[].url or url, and the fallback "${fallbackUrl}" is not usable.`,
  );
}

function normalizeSkill(entry: unknown, index: number): Effect.Effect<A2AAgentSkill, AgentCardDecodeError> {
  const label = `Agent Card skills[${index}]`;
  if (!isRecord(entry)) return cardError(`${label} must be an object.`);
  return decodeWith(A2AWireSkillSchema, entry, label).pipe(
    Effect.flatMap((skill) => {
      const id = clean(skill.id) ?? clean(skill.name);
      if (id === undefined) return cardError(`${label} needs an "id" or "name".`);
      const name = clean(skill.name) ?? id;
      const description = clean(skill.description);
      const tags = Array.isArray(skill.tags)
        ? skill.tags.filter((tag): tag is string => typeof tag === "string" && tag.trim() !== "")
        : [];
      return Effect.succeed<A2AAgentSkill>({
        id,
        name,
        ...(description !== undefined && { description }),
        ...(tags.length > 0 && { tags }),
      });
    }),
  );
}

/**
 * Validates and normalizes an A2A Agent Card (v1.0, tolerating 0.3's top-level `url`) into the
 * mesh's {@link A2AAgentCard}. `fallbackUrl` is the JSON-RPC endpoint to use when the card names
 * none. Fails with {@link AgentCardDecodeError} naming the failing field when the card is unusable.
 */
export function normalizeAgentCardEffect(
  raw: unknown,
  fallbackUrl: string,
): Effect.Effect<A2AAgentCard, AgentCardDecodeError> {
  return Effect.gen(function* () {
    if (!isRecord(raw)) {
      return yield* cardError(`Agent Card must be a JSON object, got ${describeType(raw)}.`);
    }
    const wire = yield* decodeWith(A2AWireAgentCardSchema, raw, "Agent Card");
    const name = clean(wire.name);
    if (name === undefined) return yield* cardError(`Agent Card is missing a non-empty "name".`);
    const url = yield* resolveEndpoint(wire, fallbackUrl);
    const skills = yield* Effect.forEach(wire.skills ?? [], normalizeSkill);
    const description = clean(wire.description);
    const version = clean(wire.version);
    const candidate = {
      name,
      url,
      skills,
      ...(description !== undefined && { description }),
      ...(version !== undefined && { version }),
      ...(wire.capabilities != null && { capabilities: wire.capabilities }),
    };
    // Final check against the stored contract, so nothing malformed reaches the mesh store.
    return yield* Schema.decodeUnknownEffect(A2AAgentCardSchema)(candidate).pipe(
      Effect.mapError((error) => new AgentCardDecodeError({ message: `Agent Card is invalid: ${error.message}` })),
    );
  });
}

/** Sync facade over {@link normalizeAgentCardEffect}. Throws {@link AgentCardError}. */
export function normalizeAgentCard(raw: unknown, fallbackUrl: string): A2AAgentCard {
  const result = Effect.runSync(Effect.result(normalizeAgentCardEffect(raw, fallbackUrl)));
  if (Result.isFailure(result)) throw new AgentCardError(result.failure.message);
  return result.success;
}

/** The original name for {@link normalizeAgentCard}; kept for existing callers. */
export const parseAgentCard = normalizeAgentCard;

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

// ---------------------------------------------------------------------------------------------
// A2A v1.0 JSON-RPC SendMessage over effect/http
// ---------------------------------------------------------------------------------------------

export interface SendA2AMessageInput {
  /** JSON-RPC endpoint, absolute or relative to `origin`. */
  readonly rpcUrl: string;
  readonly text: string;
  /** Continue an existing A2A context (one durable eve session on an eve peer). */
  readonly contextId?: string;
  /** Resolves a relative `rpcUrl`, such as `/eve/analyst/v1/a2a`. */
  readonly origin?: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** Per-attempt timeout. Defaults to 15 seconds. */
  readonly timeoutMs?: number;
  readonly messageId?: string;
  /** Promise facade only: the `fetch` the `FetchHttpClient` layer sends through. */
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

/** Thrown by the Promise facade for transport, HTTP, and JSON-RPC errors from a peer. */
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

const DEFAULT_SEND_TIMEOUT = "15 seconds";
/** HTTP statuses where the peer (or its gateway) refused the request before handling it. */
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
/** 200 ms, 400 ms: at most two retries. */
const SEND_RETRY_SCHEDULE = Schedule.max([Schedule.exponential("200 millis"), Schedule.recurs(2)]);

/**
 * Only retry failures where the peer can't have acted on the message: connection failures and
 * gateway refusals. A timeout is not retried, since the peer may still be working on the first
 * delivery. Every attempt reuses the same JSON-RPC id and `messageId`, so a peer can dedupe.
 */
function isRetryable(error: A2ASendError): boolean {
  return Match.value(error).pipe(
    Match.tag("PeerUnreachableError", (failure) => failure.reason === "transport"),
    Match.tag("A2ARpcError", (failure) => failure.status !== undefined && RETRYABLE_STATUSES.has(failure.status)),
    Match.exhaustive,
  );
}

const JsonRpcErrorSchema = Schema.Struct({
  code: Schema.optionalKey(Schema.Unknown),
  message: Schema.optionalKey(Schema.Unknown),
});

const JsonRpcResponseSchema = Schema.Struct({
  result: Schema.optionalKey(Schema.Unknown),
  error: Schema.optionalKey(Schema.Unknown),
});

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

function resolveSendEndpoint(input: SendA2AMessageInput): Effect.Effect<string, PeerUnreachableError> {
  return Effect.try({
    try: () => (input.origin ? new URL(input.rpcUrl, input.origin).toString() : input.rpcUrl),
    catch: () =>
      new PeerUnreachableError({
        endpoint: input.rpcUrl,
        reason: "invalid-endpoint",
        message: `A2A endpoint "${input.rpcUrl}" is not a valid URL.`,
      }),
  }).pipe(
    Effect.flatMap((endpoint) =>
      /^https?:\/\//i.test(endpoint)
        ? Effect.succeed(endpoint)
        : Effect.fail(
            new PeerUnreachableError({
              endpoint,
              reason: "invalid-endpoint",
              message: `A2A endpoint "${endpoint}" is relative; pass an origin to resolve it.`,
            }),
          ),
    ),
  );
}

/**
 * Sends one A2A v1.0 JSON-RPC `SendMessage` through the `HttpClient` in context and waits for the
 * blocking response. eve peers return a terminal or interrupted task, or a working task once their
 * `maxBlockingMs` passes. Each attempt is bounded by `timeoutMs` (15 s by default); refused
 * connections and gateway errors retry twice with exponential backoff.
 */
export function sendA2AMessageEffect(
  input: SendA2AMessageInput,
): Effect.Effect<SendA2AMessageResult, A2ASendError, HttpClient.HttpClient> {
  return Effect.gen(function* () {
    const endpoint = yield* resolveSendEndpoint(input);
    const client = yield* HttpClient.HttpClient;
    const messageId = input.messageId ?? crypto.randomUUID();
    const request = HttpClientRequest.post(endpoint).pipe(
      HttpClientRequest.setHeaders({
        "content-type": "application/json",
        "a2a-version": "1.0",
        accept: "application/json",
        ...input.headers,
      }),
      HttpClientRequest.bodyJsonUnsafe({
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
      }),
    );

    const attempt = Effect.gen(function* () {
      const started = performance.now();
      const response = yield* client.execute(request).pipe(
        Effect.timeout(input.timeoutMs ?? DEFAULT_SEND_TIMEOUT),
        Effect.mapError(
          (error) =>
            new PeerUnreachableError({
              endpoint,
              reason: error._tag === "TimeoutError" ? "timeout" : "transport",
              message:
                error._tag === "TimeoutError"
                  ? `A2A request to ${endpoint} timed out.`
                  : `A2A request to ${endpoint} failed: ${error.message}`,
            }),
        ),
      );
      const latencyMs = Math.round(performance.now() - started);
      const payload = yield* response.json.pipe(
        Effect.map((json): unknown => json),
        Effect.orElseSucceed(() => undefined),
      );
      if (response.status < 200 || response.status >= 300) {
        return yield* new A2ARpcError({
          endpoint,
          status: response.status,
          message: `A2A peer ${endpoint} answered HTTP ${response.status}.`,
        });
      }
      return { status: response.status, payload, latencyMs };
    }).pipe(Effect.retry({ schedule: SEND_RETRY_SCHEDULE, while: isRetryable }));

    const { status, payload, latencyMs } = yield* attempt;
    const envelope = Option.getOrUndefined(Schema.decodeUnknownOption(JsonRpcResponseSchema)(payload));
    if (envelope === undefined || !isRecord(payload)) {
      return yield* new A2ARpcError({ endpoint, status, message: `A2A peer ${endpoint} returned a non-JSON-RPC body.` });
    }
    if (isRecord(envelope.error)) {
      const rpc = Schema.decodeUnknownSync(JsonRpcErrorSchema)(envelope.error);
      const code = typeof rpc.code === "number" ? rpc.code : undefined;
      const message = typeof rpc.message === "string" ? rpc.message : "unknown";
      return yield* new A2ARpcError({
        endpoint,
        status,
        message: `A2A peer error ${code ?? ""}: ${message}`.trim(),
        ...(code !== undefined && { rpcCode: code }),
      });
    }
    const result = envelope.result;
    const task = isRecord(result) && isRecord(result.task) ? result.task : undefined;
    const taskStatus = task !== undefined && isRecord(task.status) ? task.status : undefined;
    return {
      messageId,
      latencyMs,
      text: extractA2AText(result),
      state: typeof taskStatus?.state === "string" ? taskStatus.state : "MESSAGE",
      ...(typeof task?.id === "string" && { taskId: task.id }),
      ...(typeof task?.contextId === "string" && { contextId: task.contextId }),
    } satisfies SendA2AMessageResult;
  }).pipe(
    Effect.withSpan("bridge.a2a.sendMessage", { attributes: { "a2a.rpc_url": input.rpcUrl } }),
  );
}

/**
 * Promise facade over {@link sendA2AMessageEffect}, providing `FetchHttpClient.layer` (and
 * `input.fetchImpl` as its `fetch`, when given). Rejects with {@link A2ACallError}.
 */
export async function sendA2AMessage(input: SendA2AMessageInput): Promise<SendA2AMessageResult> {
  let program = sendA2AMessageEffect(input).pipe(Effect.provide(FetchHttpClient.layer));
  if (input.fetchImpl !== undefined) program = program.pipe(Effect.provideService(FetchHttpClient.Fetch, input.fetchImpl));
  const exit = await Effect.runPromiseExit(program);
  if (Exit.isSuccess(exit)) return exit.value;
  const failure = Exit.findErrorOption(exit);
  if (Option.isSome(failure)) {
    const error = failure.value;
    throw new A2ACallError(error.message, error.status, error._tag === "A2ARpcError" ? error.rpcCode : undefined);
  }
  throw new A2ACallError(`A2A request to ${input.rpcUrl} failed unexpectedly.`);
}

/**
 * Outbound bearer for a peer, read from `BRIDGE_A2A_TOKEN_<SLUG>` (slug uppercased, dashes as
 * underscores). Tokens stay in the environment; the mesh store never holds credentials.
 */
export function peerAuthHeaders(slug: string): Record<string, string> {
  const key = `BRIDGE_A2A_TOKEN_${slug.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
  const token = typeof process === "undefined" ? undefined : process.env[key];
  return token ? { authorization: `Bearer ${token}` } : {};
}
