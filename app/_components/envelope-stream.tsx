"use client";

import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import { track } from "@vercel/analytics";
import { ArrowRight, Check, Play, ShieldAlert, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { ProtocolEnvelope, ProtocolKind } from "@/lib/contracts";
import { cn } from "@/lib/utils";

import { clockTime, FILTER_LANES, isProtocol, protocolMeta, relativeTime, shortEnvelopeId } from "./protocol-meta";
import { CopyButton, JsonView, LaneSwatch, ProtocolBadge, studioButton, studioButtonSm } from "./ui";

const ALL = "all";

/**
 * Segmented protocol filter (All, A2A, MCP, ACP, Remote-Eve) with each lane's dash swatch and a live
 * count. A ui-sdk Segmented Control: one tab stop, arrow keys between items, and it is visible to
 * the page's agent bridge over WebMCP.
 */
export function ProtocolFilter({
  value,
  onChange,
  total,
  counts,
}: {
  readonly value: ProtocolKind | null;
  readonly onChange: (protocol: ProtocolKind | null) => void;
  readonly total: number;
  readonly counts: ReadonlyMap<ProtocolKind, number>;
}) {
  return (
    <SegmentedControl
      aria-label="Filter by protocol"
      value={value ?? ALL}
      onValueChange={(next) => onChange(isProtocol(next) ? next : null)}
      className="relative isolate inline-flex flex-wrap items-center gap-0.5 rounded-lg border border-line-strong bg-deck p-0.5 max-[480px]:grid max-[480px]:w-full max-[480px]:grid-cols-3"
    >
      <SegmentedControlIndicator className="absolute top-(--segmented-control-indicator-top) left-(--segmented-control-indicator-left) -z-10 h-(--segmented-control-indicator-height) w-(--segmented-control-indicator-width) rounded-md bg-raise shadow-[inset_0_0_0_1px_var(--line-2)] transition-[left,top,width] duration-200 not-data-visible:hidden data-[activation-direction=none]:transition-none" />
      {[ALL, ...FILTER_LANES].map((item) => {
        const protocol = isProtocol(item) ? item : null;
        const count = protocol ? (counts.get(protocol) ?? 0) : total;
        return (
          <SegmentedControlItem
            key={item}
            value={item}
            className="inline-flex min-h-[30px] cursor-pointer items-center justify-center gap-1.5 rounded-md px-2.5 py-1 text-[13px] font-medium whitespace-nowrap text-ink-2 transition-colors outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ring data-checked:text-ink"
          >
            <LaneSwatch protocol={protocol ?? "all"} />
            {protocol ? protocolMeta(protocol).label : "All"}
            <span className="font-mono text-[11.5px] text-ink-3">{count}</span>
          </SegmentedControlItem>
        );
      })}
    </SegmentedControl>
  );
}

function latencyTone(envelope: ProtocolEnvelope): string {
  if (envelope.status === "awaiting_approval") return "text-warn";
  if (envelope.status === "error") return "text-bad";
  if (envelope.latencyMs < 250) return "text-ok";
  if (envelope.latencyMs < 5000) return "text-ink-2";
  return "text-warn";
}

function latencyText(envelope: ProtocolEnvelope): string {
  if (envelope.status === "awaiting_approval") return "held";
  if (envelope.status === "error") return "error";
  return `${Math.round(envelope.latencyMs)} ms`;
}

/** Hairline envelope table, newest first. Rows select an envelope for the inspector. */
export function EnvelopeTable({
  envelopes,
  filter,
  selectedId,
  onSelect,
  freshIds,
  emptyHint,
}: {
  readonly envelopes: readonly ProtocolEnvelope[];
  readonly filter: ProtocolKind | null;
  readonly selectedId: string | null;
  readonly onSelect: (envelopeId: string) => void;
  readonly freshIds: ReadonlySet<string>;
  readonly emptyHint: string;
}) {
  const visible = filter ? envelopes.filter((e) => e.protocol === filter) : envelopes;
  const list = useRef<HTMLOListElement>(null);

  useEffect(() => {
    if (!selectedId) return;
    const row = list.current?.querySelector<HTMLElement>(`[data-envelope="${CSS.escape(selectedId)}"]`);
    row?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  return (
    <ol ref={list} aria-label="Envelopes, newest first" className="scroll-quiet max-h-[295px] overflow-y-auto">
      {visible.length === 0 ? (
        <li className="px-3 py-4 text-[13px] text-ink-3">
          {filter ? `No ${protocolMeta(filter).label} envelopes yet. ${emptyHint}` : emptyHint}
        </li>
      ) : (
        visible.map((envelope) => {
          const selected = envelope.envelopeId === selectedId;
          return (
            <li key={envelope.envelopeId}>
              <button
                type="button"
                data-envelope={envelope.envelopeId}
                aria-pressed={selected}
                onClick={() => onSelect(envelope.envelopeId)}
                title={envelope.envelopeId}
                className={cn(
                  "grid w-full cursor-pointer grid-cols-[86px_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-0.5 border-b border-line px-3 py-[7px] text-left transition-colors hover:bg-raise",
                  selected && "bg-raise shadow-[inset_2px_0_0_var(--a2a)]",
                  freshIds.has(envelope.envelopeId) && !selected && "animate-fresh",
                )}
              >
                <span className="truncate font-mono text-[12px] font-semibold">{shortEnvelopeId(envelope.envelopeId)}</span>
                <span className="flex min-w-0 items-center gap-1.5 overflow-hidden text-[13px] whitespace-nowrap">
                  <LaneSwatch protocol={envelope.protocol} />
                  <span className="truncate">{envelope.source}</span>
                  <ArrowRight className="size-3.5 shrink-0 text-ink-3" aria-label="to" />
                  <span className="truncate">{envelope.target}</span>
                </span>
                <span className={cn("text-right font-mono text-[12px]", latencyTone(envelope))}>{latencyText(envelope)}</span>
                <span className="col-[2/4] truncate text-[12px] text-ink-3">
                  {envelope.isSample ? "Sample. " : ""}
                  {envelope.summary}
                </span>
              </button>
            </li>
          );
        })
      )}
    </ol>
  );
}

/** The forwarding story for one envelope: was the caller's identity carried across the hop? */
function PrincipalCell({ envelope }: { readonly envelope: ProtocolEnvelope }) {
  if (envelope.status === "awaiting_approval") {
    return (
      <span className="inline-flex items-center gap-1.5 text-warn">
        <ShieldAlert className="size-3.5" /> Waiting for approval to forward {envelope.principalId}
      </span>
    );
  }
  if (envelope.status === "error" && !envelope.forwardedPrincipal) {
    return (
      <span className="inline-flex items-center gap-1.5 text-bad">
        <X className="size-3.5" /> Not forwarded. Hop failed or was blocked.
      </span>
    );
  }
  return envelope.forwardedPrincipal ? (
    <span className="inline-flex items-center gap-1.5 text-ok">
      <Check className="size-3.5" /> Forwarded {envelope.principalId}
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 text-ink-2">Service principal only ({envelope.principalId})</span>
  );
}

export function EnvelopeInspector({
  envelope,
  onReplay,
  onReviewApproval,
}: {
  readonly envelope: ProtocolEnvelope | undefined;
  readonly onReplay: (envelope: ProtocolEnvelope) => void;
  readonly onReviewApproval: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);

  if (!envelope) {
    return <p className="text-[13px] text-ink-3">Select an envelope to see its route, principal and payload.</p>;
  }
  return (
    <div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px]">
        <dt className="text-ink-3">Route</dt>
        <dd className="flex flex-wrap items-center gap-x-2 [overflow-wrap:anywhere]">
          {envelope.source} to {envelope.target} <ProtocolBadge protocol={envelope.protocol} />
        </dd>
        <dt className="text-ink-3">Method</dt>
        <dd className="font-mono text-[12px] [overflow-wrap:anywhere]">{envelope.method}</dd>
        <dt className="text-ink-3">Principal</dt>
        <dd>
          <PrincipalCell envelope={envelope} />
        </dd>
        <dt className="text-ink-3">Latency</dt>
        <dd>
          <span className={cn("font-mono text-[12px]", latencyTone(envelope))}>{latencyText(envelope)}</span>{" "}
          <span className="text-ink-3" title={envelope.timestamp}>
            at {clockTime(envelope.timestamp)}, {relativeTime(envelope.timestamp, now)}
          </span>
        </dd>
        <dt className="text-ink-3">Summary</dt>
        <dd className="[overflow-wrap:anywhere]">{envelope.summary}</dd>
      </dl>
      <div className="mt-2">
        {envelope.payloadPreview ? (
          <JsonView value={envelope.payloadPreview} />
        ) : (
          <p className="text-[12.5px] text-ink-3">No payload preview recorded for this envelope.</p>
        )}
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <button
          type="button"
          className={cn(studioButton, studioButtonSm)}
          onClick={() => {
            onReplay(envelope);
            track("envelope_replayed", { protocol: envelope.protocol });
          }}
        >
          <Play /> Replay hop on schematic
        </button>
        <CopyButton value={envelope.envelopeId} label="Copy envelope ID" />
        {envelope.status === "awaiting_approval" ? (
          <button type="button" className={cn(studioButton, studioButtonSm, "border-warn text-warn")} onClick={onReviewApproval}>
            <ShieldAlert /> Review approval
          </button>
        ) : null}
      </div>
    </div>
  );
}
