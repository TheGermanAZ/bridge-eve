import { Data } from "effect";

/**
 * Typed failures for the mesh's Effect programs. Each carries a `_tag`, so callers can
 * `Effect.catchTag("PeerUnreachableError", …)` or `Match.tag` instead of string-matching messages.
 * Browser-safe: imports only `effect`'s `Data`.
 */

/** An A2A Agent Card that can't be normalized. `message` names the failing field. */
export class AgentCardDecodeError extends Data.TaggedError("AgentCardDecodeError")<{
  readonly message: string;
}> {}

/** No registered peer has this slug. */
export class PeerNotFoundError extends Data.TaggedError("PeerNotFoundError")<{
  readonly slug: string;
  readonly message: string;
}> {
  static of(slug: string): PeerNotFoundError {
    return new PeerNotFoundError({ slug, message: `No peer is registered as "${slug}".` });
  }
}

/** The peer could not be reached: transport failure, timeout, or an unusable endpoint. */
export class PeerUnreachableError extends Data.TaggedError("PeerUnreachableError")<{
  readonly endpoint: string;
  readonly message: string;
  /** `transport`: no connection; `timeout`: no answer in time; `invalid-endpoint`: never sent. */
  readonly reason: "transport" | "timeout" | "invalid-endpoint";
  readonly status?: number;
}> {}

/** The peer answered with an HTTP error, a non-JSON-RPC body, or a JSON-RPC `error` object. */
export class A2ARpcError extends Data.TaggedError("A2ARpcError")<{
  readonly endpoint: string;
  readonly message: string;
  readonly status?: number;
  readonly rpcCode?: number;
}> {}

/** A policy rule denied the action outright. */
export class PolicyRejectedError extends Data.TaggedError("PolicyRejectedError")<{
  readonly rule: string;
  readonly message: string;
}> {}

/** Reading or writing a mesh document failed. */
export class MeshStorageError extends Data.TaggedError("MeshStorageError")<{
  readonly operation: "read" | "write";
  readonly document: string;
  readonly backend: "vercel-blob" | "local";
  readonly cause: unknown;
  readonly message: string;
}> {
  static of(fields: {
    readonly operation: "read" | "write";
    readonly document: string;
    readonly backend: "vercel-blob" | "local";
    readonly cause: unknown;
  }): MeshStorageError {
    const detail = fields.cause instanceof Error ? fields.cause.message : String(fields.cause);
    return new MeshStorageError({
      ...fields,
      message: `Mesh ${fields.backend} ${fields.operation} of ${fields.document} failed: ${detail}`,
    });
  }
}

export type A2ASendError = PeerUnreachableError | A2ARpcError;
