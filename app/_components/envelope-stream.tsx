"use client";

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
      <div className="scroll-quiet flex shrink-0 items-center gap-1 overflow-x-auto border-b border-line px-3 py-2">
        <FilterChip active={filter === null} onClick={() => onFilter(null)}>
          all <span className="text-faint">{envelopes.length}</span>
        </FilterChip>
        {PROTOCOLS.map((p) => (
          <FilterChip key={p} active={filter === p} onClick={() => onFilter(filter === p ? null : p)}>
            {p} <span className="text-faint">{counts.get(p) ?? 0}</span>
          </FilterChip>
        ))}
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

function FilterChip({
  active,
  onClick,
  children,
}: {
  readonly active: boolean;
  readonly onClick: () => void;
  readonly children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`shrink-0 rounded-md px-2 py-1 font-mono text-[11px] transition ${
        active ? "bg-raised text-ink ring-1 ring-line-strong" : "text-muted hover:bg-raised/60 hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}

function latencyTone(ms: number): string {
  if (ms < 250) return "text-ok";
  if (ms < 1500) return "text-muted";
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
          <p className="mt-1 truncate text-[12px] text-muted">{envelope.summary}</p>
          <div className="mt-1 flex min-w-0 items-center gap-2 font-mono text-[10.5px] text-faint">
            <span className="truncate text-muted/80">{envelope.method}</span>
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
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-raised px-2 py-1 text-[11px] text-muted transition hover:border-line-strong hover:text-ink"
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
