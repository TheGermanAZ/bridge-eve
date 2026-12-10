import { buildDynamicToolName, slugifyPeerName } from "@/lib/a2a-helpers";
import type { ProtocolKind } from "@/lib/contracts";

export interface ProtocolMeta {
  readonly label: string;
  /** CSS color (theme token) used for badges, traces and hop pulses. Follows the active finish. */
  readonly color: string;
  readonly description: string;
}

export const PROTOCOLS: readonly ProtocolKind[] = ["web", "acp", "mcp", "a2a", "remote-eve"];

/** The protocol filter bar: every lane a hub hop can ride, Web excepted (it is the studio itself). */
export const FILTER_LANES: readonly ProtocolKind[] = ["a2a", "mcp", "acp", "remote-eve"];

export const PROTOCOL_META: Record<ProtocolKind, ProtocolMeta> = {
  web: {
    label: "Web",
    color: "var(--color-p-web)",
    description: "Browser session over eve's HTTP session API",
  },
  acp: {
    label: "ACP",
    color: "var(--color-p-acp)",
    description: "Agent Client Protocol over stdio (`eve acp`, e.g. Zed)",
  },
  mcp: {
    label: "MCP",
    color: "var(--color-p-mcp)",
    description: "Model Context Protocol Streamable HTTP (Claude Code, Cursor)",
  },
  a2a: {
    label: "A2A",
    color: "var(--color-p-a2a)",
    description: "Agent2Agent JSON-RPC with OIDC-forwarded principal",
  },
  "remote-eve": {
    label: "Remote-Eve",
    color: "var(--color-p-remote)",
    description: "Native eve-to-eve remote session delegation",
  },
};

export function protocolMeta(protocol: string): ProtocolMeta {
  return (
    (PROTOCOL_META as Record<string, ProtocolMeta | undefined>)[protocol] ?? {
      label: protocol,
      color: "var(--color-muted-foreground)",
      description: protocol,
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
