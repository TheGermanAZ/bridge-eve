"use client";

import { Fragment, useEffect, useRef, type ReactNode } from "react";

import type { ProtocolEnvelope } from "@/lib/contracts";

import { clockTime, protocolMeta, shortEnvelopeId } from "./protocol-meta";
import { CopyButton, Swatch } from "./ui";

function fmtMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(ms >= 10_000 ? 0 : 1)} s` : `${Math.round(ms)} ms`;
}

/** Payload preview with keys in ink, strings in the accent and numbers in green. */
function JsonPreview({ value }: { readonly value: Record<string, unknown> }) {
  const lines = JSON.stringify(value, null, 2).split("\n");
  return (
    <pre>
      {lines.map((line, i) => {
        const m = /^(\s*)("[^"]*")(:\s?)(.*)$/.exec(line);
        if (!m) return <Fragment key={i}>{line}{"\n"}</Fragment>;
        const [, indent, key, colon, rest] = m;
        const raw = rest!.replace(/,$/, "");
        const comma = rest!.endsWith(",") ? "," : "";
        const cls = raw.startsWith('"') ? "s" : /^(-?\d|true|false)/.test(raw) ? "v" : undefined;
        return (
          <Fragment key={i}>
            {indent}
            <span className="k">{key}</span>
            {colon}
            {cls ? <span className={cls}>{raw}</span> : raw}
            {comma}
            {"\n"}
          </Fragment>
        );
      })}
    </pre>
  );
}

export interface HeldDetail {
  readonly envelopeId: string;
  readonly why: string | null;
  readonly message: string | null;
}

/**
 * The envelope column: every hop the hub recorded, newest first. A row expands in place to its
 * route, principal and payload; J and K walk the rows.
 */
export function EnvelopeLog({
  envelopes,
  allEnvelopes,
  selectedId,
  onSelect,
  heldIds,
  live,
  freshIds,
  empty,
  now,
  onReplay,
  onReviewHold,
}: {
  readonly envelopes: readonly ProtocolEnvelope[];
  /** The unfiltered list, newest first, for finding how a hold settled. */
  readonly allEnvelopes: readonly ProtocolEnvelope[];
  readonly selectedId: string | null;
  readonly onSelect: (envelopeId: string | null) => void;
  readonly heldIds: ReadonlySet<string>;
  readonly live: HeldDetail | null;
  readonly freshIds: ReadonlySet<string>;
  readonly empty: ReactNode;
  readonly now: number;
  readonly onReplay: (envelope: ProtocolEnvelope) => void;
  readonly onReviewHold: () => void;
}) {
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (!selectedId) return;
    list.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(selectedId)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  return (
    <ol ref={list} className="rows" aria-label="Envelopes, newest first">
      {envelopes.length === 0 ? <li className="empty">{empty}</li> : null}
      {envelopes.map((e) => {
        const meta = protocolMeta(e.protocol);
        const open = selectedId === e.envelopeId;
        const isHeld = heldIds.has(e.envelopeId);
        const wasHeld = e.status === "awaiting_approval" && !isHeld;
        const outcome = wasHeld
          ? allEnvelopes.find(
              (x) =>
                x.source === e.source &&
                x.target === e.target &&
                Date.parse(x.timestamp) >= Date.parse(e.timestamp) &&
                x.status !== "awaiting_approval",
            )
          : undefined;
        const notSent = e.status === "error" && e.latencyMs === 0;
        const right = isHeld ? (
          <span className="pill held">Held</span>
        ) : e.status === "error" ? (
          <span className="pill err">{notSent ? "Not sent" : "Failed"}</span>
        ) : wasHeld ? (
          <span className="r">
            {outcome ? `${outcome.status === "ok" ? "approved" : "denied"} ${clockTime(outcome.timestamp).slice(0, 5)}` : "answered"}
          </span>
        ) : (
          <span className="r">{fmtMs(e.latencyMs)}</span>
        );
        const detail = live && live.envelopeId === e.envelopeId ? live : null;
        return (
          <li key={e.envelopeId} className={freshIds.has(e.envelopeId) ? "fresh" : undefined}>
            <button
              type="button"
              className="row"
              data-id={e.envelopeId}
              aria-expanded={open}
              title={e.envelopeId}
              onClick={() => onSelect(open ? null : e.envelopeId)}
            >
              <span className="t">{clockTime(e.timestamp)}</span>
              <span className="min-w-0">
                <span className="route">
                  <Swatch protocol={e.protocol} />
                  <span className="src">{e.source}</span>
                  <span className="ar" aria-label="to">
                    →
                  </span>
                  <span className="dst">{e.target}</span>
                </span>
                <span className="sum">
                  {e.isSample ? "Sample. " : ""}
                  {e.summary}
                </span>
              </span>
              {right}
            </button>
            {open ? (
              <div className="detail">
                <dl>
                  <dt>Envelope</dt>
                  <dd>
                    <code>{shortEnvelopeId(e.envelopeId)}</code>
                  </dd>
                  <dt>Method</dt>
                  <dd>
                    <code>{e.method}</code>
                  </dd>
                  <dt>Protocol</dt>
                  <dd>
                    {meta.label}, {meta.wire}
                  </dd>
                  <dt>Principal</dt>
                  <dd>
                    <code>{e.principalId || "none"}</code>
                  </dd>
                  <dt>Identity</dt>
                  <dd>{e.forwardedPrincipal ? `Forwarded to ${e.target}` : "Not forwarded"}</dd>
                  {detail?.why ? (
                    <>
                      <dt>Why</dt>
                      <dd>{detail.why}</dd>
                    </>
                  ) : null}
                  {detail?.message ? (
                    <>
                      <dt>Message</dt>
                      <dd className="msg-full">{detail.message}</dd>
                    </>
                  ) : null}
                  <dt>Latency</dt>
                  <dd>
                    {isHeld
                      ? `held ${Math.max(0, Math.round((now - Date.parse(e.timestamp)) / 60_000))} min`
                      : notSent
                        ? "None, nothing was sent"
                        : fmtMs(e.latencyMs)}
                  </dd>
                </dl>
                {e.payloadPreview ? <JsonPreview value={e.payloadPreview} /> : null}
                <p className="detail-acts">
                  {isHeld && live ? (
                    <button type="button" className="linkbtn" onClick={onReviewHold}>
                      Review the hold
                    </button>
                  ) : null}
                  {e.status !== "error" ? (
                    <button type="button" className="linkbtn" onClick={() => onReplay(e)}>
                      Replay on the mesh
                    </button>
                  ) : null}
                  <CopyButton value={e.envelopeId} label="Copy envelope id" />
                </p>
              </div>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
