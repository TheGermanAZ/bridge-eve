"use client";

import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import { ArrowUpRight, ChevronRight, Play, ShieldAlert, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";

import type { ProtocolEnvelope, ProtocolKind } from "@/lib/contracts";

import { PROTOCOLS, relativeTime } from "./protocol-meta";
import { CopyButton, JsonView, ProtocolBadge, StatusBadge } from "./ui";

export function EnvelopeStream({
  envelopes,
  filter,
  onFilter,
  freshIds,
  onReplay,
  emptyHint,
}: {
  readonly envelopes: readonly ProtocolEnvelope[];
  readonly filter: ProtocolKind | null;
  readonly onFilter: (protocol: ProtocolKind | null) => void;
  readonly freshIds: ReadonlySet<string>;
  readonly onReplay: (envelope: ProtocolEnvelope) => void;
  readonly emptyHint: string;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);

  const counts = new Map<ProtocolKind, number>();
  for (const e of envelopes) counts.set(e.protocol, (counts.get(e.protocol) ?? 0) + 1);
  const visible = filter ? envelopes.filter((e) => e.protocol === filter) : envelopes;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="scroll-quiet shrink-0 overflow-x-auto border-b border-line px-3 py-2">
        <ProtocolFilter
          value={filter}
          onChange={onFilter}
          total={envelopes.length}
          counts={counts}
          label="Filter envelopes by protocol"
        />
      </div>

      <ol className="scroll-quiet min-h-0 flex-1 overflow-y-auto">
        {visible.length === 0 ? (
          <li className="px-4 py-10 text-center text-[12px] text-faint">
            {filter ? `No ${filter} envelopes yet.` : emptyHint}
          </li>
        ) : (
          visible.map((envelope) => (
            <EnvelopeRow
              key={envelope.envelopeId}
              envelope={envelope}
              now={now}
              fresh={freshIds.has(envelope.envelopeId)}
              expanded={expanded === envelope.envelopeId}
              onToggle={() => setExpanded((cur) => (cur === envelope.envelopeId ? null : envelope.envelopeId))}
              onReplay={() => onReplay(envelope)}
            />
          ))
        )}
      </ol>
    </div>
  );
}

export const PROTOCOL_FILTER_LABELS: Record<ProtocolKind, string> = {
  web: "Web",
  a2a: "A2A",
  mcp: "MCP",
  acp: "ACP",
  "remote-eve": "Remote",
};

const FILTER_ORDER: readonly ProtocolKind[] = ["web", "a2a", "mcp", "acp", "remote-eve"];
const ALL = "all";

function asProtocol(value: string | null): ProtocolKind | null {
  return value !== null && (PROTOCOLS as readonly string[]).includes(value) ? (value as ProtocolKind) : null;
}

/**
 * One-of-six protocol filter (All, Web, A2A, MCP, ACP, Remote). A ui-sdk Segmented Control: a
 * single tab stop, arrow keys between items, and an indicator that slides to the choice.
 */
export function ProtocolFilter({
  value,
  onChange,
  label,
  total,
  counts,
}: {
  readonly value: ProtocolKind | null;
  readonly onChange: (protocol: ProtocolKind | null) => void;
  readonly label: string;
  readonly total?: number;
  readonly counts?: ReadonlyMap<ProtocolKind, number>;
}) {
  return (
    <SegmentedControl
      aria-label={label}
      value={value ?? ALL}
      onValueChange={(next) => onChange(asProtocol(next))}
      className="relative isolate inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-line bg-canvas p-0.5"
    >
      <SegmentedControlIndicator className="absolute top-(--segmented-control-indicator-top) left-(--segmented-control-indicator-left) -z-10 h-(--segmented-control-indicator-height) w-(--segmented-control-indicator-width) rounded-md bg-raised ring-1 ring-line-strong transition-[left,width] duration-200 not-data-visible:hidden data-[activation-direction=none]:transition-none" />
      {[ALL, ...FILTER_ORDER].map((item) => {
        const protocol = asProtocol(item);
        const count = protocol ? (counts?.get(protocol) ?? 0) : total;
        return (
          <SegmentedControlItem
            key={item}
            value={item}
            className="shrink-0 rounded-md px-2 py-1 font-mono text-[11px] text-muted-foreground transition-colors outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/50 data-checked:text-ink"
          >
            {protocol ? PROTOCOL_FILTER_LABELS[protocol] : "All"}
            {count !== undefined ? <span className="ml-1 text-faint">{count}</span> : null}
          </SegmentedControlItem>
        );
      })}
    </SegmentedControl>
  );
}

function latencyTone(ms: number): string {
  if (ms < 250) return "text-ok";
  if (ms < 1500) return "text-muted-foreground";
  if (ms < 5000) return "text-warn";
  return "text-bad";
}

function EnvelopeRow({
  envelope,
  now,
  fresh,
  expanded,
  onToggle,
  onReplay,
}: {
  readonly envelope: ProtocolEnvelope;
  readonly now: number;
  readonly fresh: boolean;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly onReplay: () => void;
}) {
  return (
    <li
      className={`border-b border-line/70 transition-colors ${fresh ? "animate-slide-in bg-p-a2a/[0.04]" : ""} ${
        expanded ? "bg-raised/60" : "hover:bg-raised/40"
      }`}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="grid w-full grid-cols-[auto_1fr_auto] items-start gap-x-2.5 px-3 py-2.5 text-left focus-visible:bg-raised focus-visible:outline-none"
      >
        <ChevronRight className={`mt-1 size-3 text-faint transition-transform ${expanded ? "rotate-90" : ""}`} />
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <ProtocolBadge protocol={envelope.protocol} size="xs" />
            <span className="truncate font-mono text-[11.5px] text-ink">
              {envelope.source}
              <span className="px-1 text-faint">→</span>
              {envelope.target}
            </span>
            {envelope.isSample ? (
              <span className="rounded border border-line px-1 font-mono text-[9px] tracking-wider text-faint uppercase">
                sample
              </span>
            ) : null}
          </div>
          <p className="mt-1 truncate text-[12px] text-muted-foreground">{envelope.summary}</p>
          <div className="mt-1 flex min-w-0 items-center gap-2 font-mono text-[10.5px] text-faint">
            <span className="truncate text-muted-foreground/80">{envelope.method}</span>
            <span>·</span>
            <span
              className="inline-flex min-w-0 items-center gap-1"
              title={
                envelope.forwardedPrincipal
                  ? "Caller identity forwarded across the hop (OIDC)"
                  : "Hop ran as the service principal, not the end user"
              }
            >
              {envelope.forwardedPrincipal ? (
                <ShieldCheck className="size-3 shrink-0 text-ok" />
              ) : (
                <ShieldAlert className="size-3 shrink-0 text-faint" />
              )}
              <span className="truncate">{envelope.principalId}</span>
            </span>
          </div>
        </div>
        <div className="flex flex-col items-end gap-1">
          <span className={`font-mono text-[11px] tabular-nums ${latencyTone(envelope.latencyMs)}`}>
            {Math.round(envelope.latencyMs)} ms
          </span>
          <span className="text-[10.5px] text-faint" title={envelope.timestamp}>
            {relativeTime(envelope.timestamp, now)}
          </span>
          {envelope.status !== "ok" ? <StatusBadge status={envelope.status} /> : null}
        </div>
      </button>

      {expanded ? (
        <div className="animate-fade-in space-y-2 px-3 pb-3 pl-8">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onReplay}
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-raised px-2 py-1 text-[11px] text-muted-foreground transition hover:border-line-strong hover:text-ink"
            >
              <Play className="size-3" /> Replay hop on graph
            </button>
            <CopyButton value={envelope.envelopeId} label="Copy id" />
            <span className="ml-auto inline-flex items-center gap-1 font-mono text-[10px] text-faint">
              <ArrowUpRight className="size-3" />
              {envelope.forwardedPrincipal ? "principal forwarded" : "principal not forwarded"}
            </span>
          </div>
          {envelope.payloadPreview ? (
            <JsonView value={envelope.payloadPreview} maxHeight="14rem" />
          ) : (
            <p className="text-[11.5px] text-faint">No payload preview recorded for this envelope.</p>
          )}
        </div>
      ) : null}
    </li>
  );
}
