import { buildDynamicToolName, slugifyPeerName } from "@/lib/a2a-helpers";
import type { ProtocolKind } from "@/lib/contracts";

export interface ProtocolMeta {
  readonly label: string;
  /** The wire the lane rides, as the envelope detail names it. */
  readonly wire: string;
  /** Strand gradient: the lane's two ribbon colours. Colour lives only in these strands. */
  readonly a: string;
  readonly b: string;
}

export const PROTOCOLS: readonly ProtocolKind[] = ["web", "acp", "mcp", "a2a", "remote-eve"];

/** The protocol lanes in the top bar, after All. Web is the studio itself, so it has no lane. */
export const FILTER_LANES: readonly ProtocolKind[] = ["a2a", "mcp", "acp", "remote-eve"];

export const PROTOCOL_META: Record<ProtocolKind, ProtocolMeta> = {
  web: { label: "Web", wire: "eve HTTP session", a: "#bcd0ff", b: "#a9a6fb" },
  mcp: { label: "MCP", wire: "Streamable HTTP MCP", a: "#7f7dfc", b: "#c35cf0" },
  acp: { label: "ACP", wire: "Agent Client Protocol", a: "#ff6a5a", b: "#ff9312" },
  a2a: { label: "A2A", wire: "A2A v1.0 JSON-RPC", a: "#f44bcc", b: "#ff6fa6" },
  "remote-eve": { label: "Remote-Eve", wire: "eve remote-agent protocol", a: "#533afd", b: "#7f7dfc" },
};

export function protocolMeta(protocol: string): ProtocolMeta {
  return (
    (PROTOCOL_META as Record<string, ProtocolMeta | undefined>)[protocol] ?? {
      label: protocol,
      wire: protocol,
      a: "#c4cfdc",
      b: "#c4cfdc",
    }
  );
}

export function isProtocol(value: unknown): value is ProtocolKind {
  return typeof value === "string" && (PROTOCOLS as readonly string[]).includes(value);
}

export function relativeTime(iso: string, now: number): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "unknown";
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return new Date(then).toLocaleDateString();
}

/** 24-hour wall clock for an ISO timestamp, e.g. `14:03:27`. */
export function clockTime(iso: string): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return "unknown";
  return [then.getHours(), then.getMinutes(), then.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}

/** A compact envelope id for dense tables; the full id stays in titles and the inspector. */
export function shortEnvelopeId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 4)}…${id.slice(-6)}` : id;
}

/** Same naming the hub applies when it wraps a peer with `defineDynamic`: `a2a_<slug>`. */
export function toolNameForSlug(slug: string): string {
  return buildDynamicToolName(slugifyPeerName(slug));
}

export function slugFromUrl(raw: string): string {
  try {
    const url = new URL(raw, "http://placeholder.local");
    const parts = url.pathname.split("/").filter(Boolean);
    // /eve/<agent>/v1/a2a -> <agent>
    const eveIndex = parts.indexOf("eve");
    if (eveIndex !== -1 && parts[eveIndex + 1] && parts[eveIndex + 1] !== "v1") {
      return parts[eveIndex + 1]!;
    }
    const host = url.hostname === "placeholder.local" ? "" : url.hostname.split(".")[0];
    return slugifyPeerName(host || parts.at(-1) || "peer");
  } catch {
    return "peer";
  }
}

/** Hostname of a peer URL, or the path for workspace members. */
export function hostOf(raw: string): string {
  try {
    const url = new URL(raw, "http://placeholder.local");
    return url.hostname === "placeholder.local" ? url.pathname : url.hostname;
  } catch {
    return raw;
  }
}
