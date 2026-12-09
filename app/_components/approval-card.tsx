"use client";

import { APPROVE_OPTION_ID, DENY_OPTION_ID } from "eve/events";
import { signInEnding, type Interaction } from "eve/react";
import { ArrowUpRight, Check, LoaderCircle, ShieldAlert, X } from "lucide-react";
import { useState } from "react";

import { JsonView } from "./ui";

type Answer = { interactionId: string; optionId?: string; text?: string };

const OUTCOME_COPY: Record<string, { label: string; tone: string }> = {
  accepted: { label: "Approved", tone: "text-ok border-ok/30 bg-ok/5" },
  declined: { label: "Declined", tone: "text-bad border-bad/30 bg-bad/5" },
  withdrawn: { label: "Withdrawn", tone: "text-muted border-line bg-raised" },
  interrupted: { label: "Interrupted", tone: "text-muted border-line bg-raised" },
  abandoned: { label: "Abandoned", tone: "text-muted border-line bg-raised" },
  expired: { label: "Expired", tone: "text-warn border-warn/30 bg-warn/5" },
  invalid: { label: "Invalid answer", tone: "text-bad border-bad/30 bg-bad/5" },
  failed: { label: "Failed", tone: "text-bad border-bad/30 bg-bad/5" },
};

/**
 * Inline card for a `ctx.ask` approval or question. The interaction stays `open` until eve
 * decides it, not when we submit, so a refused answer leaves the card answerable again.
 */
export function ApprovalCard({
  interaction,
  disabled,
  onRespond,
}: {
  readonly interaction: Interaction;
  readonly disabled: boolean;
  readonly onRespond: (answers: readonly Answer[]) => Promise<unknown>;
}) {
  const { request, interactionId, status, outcome, call, answer } = interaction;
  const [text, setText] = useState("");
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (request.kind === "sign-in") {
    const signIn = request.signIn;
    const name = signIn?.displayName ?? signIn?.name ?? "Connection";
    if (status === "settled" && outcome) {
      return (
        <p className="rounded-lg border border-line bg-raised px-3 py-2 text-[12px] text-muted">
          {name}: {signInEnding(outcome)}.
        </p>
      );
    }
    return (
      <div className="rounded-xl border border-warn/30 bg-warn/5 p-3">
        <p className="text-[12.5px] font-medium text-ink">Sign in to {name}</p>
        <p className="mt-0.5 text-[12px] text-muted">{signIn?.instructions ?? request.prompt}</p>
        {signIn?.userCode ? (
          <code className="mt-2 inline-block rounded bg-canvas px-2 py-1 font-mono text-[13px] tracking-widest text-ink">
            {signIn.userCode}
          </code>
        ) : null}
        {signIn?.url ? (
          <a
            href={signIn.url}
            target="_blank"
            rel="noreferrer"
            className="mt-2 inline-flex items-center gap-1 text-[12px] text-p-a2a hover:underline"
          >
            Open sign-in <ArrowUpRight className="size-3" />
          </a>
        ) : null}
      </div>
    );
  }

  if (status === "settled") {
    const copy = OUTCOME_COPY[outcome ?? ""] ?? { label: outcome ?? "Settled", tone: "text-muted border-line bg-raised" };
    return (
      <div className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-[12px] ${copy.tone}`}>
        {outcome === "accepted" ? <Check className="size-3.5" /> : outcome === "declined" ? <X className="size-3.5" /> : null}
        <span className="font-medium">{copy.label}</span>
        <span className="truncate text-muted">· {request.title ?? request.prompt}</span>
        {answer?.text ? <span className="truncate text-muted">“{answer.text}”</span> : null}
      </div>
    );
  }

  const isApproval = request.kind === "approval";
  const options =
    request.options && request.options.length > 0
      ? request.options
      : isApproval
        ? [
            { id: APPROVE_OPTION_ID, label: "Approve", style: "primary" as const },
            { id: DENY_OPTION_ID, label: "Deny", style: "danger" as const },
          ]
        : [];
  const allowText = request.allowFreeform === true || options.length === 0;
  const submitted = answer !== undefined;

  async function send(next: Answer, key: string) {
    setSending(key);
    setError(null);
    try {
      await onRespond([next]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(null);
    }
  }

  return (
    <div className="relative animate-fade-in overflow-hidden rounded-xl border border-warn/35 bg-gradient-to-b from-warn/[0.07] to-transparent p-3.5">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 rounded-md bg-warn/15 p-1 text-warn">
          <ShieldAlert className="size-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[10.5px] font-medium tracking-[0.14em] text-warn uppercase">
            {isApproval ? "Approval required · ctx.ask" : request.kind === "budget" ? "Budget check" : "Question · ctx.ask"}
          </p>
          <p className="mt-0.5 text-[13px] font-medium text-ink">{request.title ?? request.prompt}</p>
          {request.title ? <p className="mt-0.5 text-[12px] leading-relaxed text-muted">{request.prompt}</p> : null}
        </div>
      </div>

      {call ? (
        <div className="mt-2.5">
          <p className="mb-1 font-mono text-[10.5px] text-faint">
            tool <span className="text-p-a2a">{call.name}</span>
          </p>
          {call.input !== undefined ? <JsonView value={call.input} maxHeight="9rem" /> : null}
        </div>
      ) : null}

      {request.link ? (
        <a
          href={request.link.url}
          target="_blank"
          rel="noreferrer"
          className="mt-2 inline-flex items-center gap-1 text-[12px] text-p-a2a hover:underline"
        >
          {request.link.label ?? request.link.url} <ArrowUpRight className="size-3" />
        </a>
      ) : null}

      {options.length > 0 ? (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {options.map((option) => {
            const style = option.style ?? "default";
            const cls =
              style === "primary"
                ? "bg-ink text-canvas hover:bg-white"
                : style === "danger"
                  ? "border border-bad/40 text-bad hover:bg-bad/10"
                  : "border border-line-strong text-ink hover:border-faint";
            const chosen = answer?.optionId === option.id;
            return (
              <button
                key={option.id}
                type="button"
                title={option.description}
                disabled={disabled || sending !== null}
                onClick={() => void send({ interactionId, optionId: option.id }, option.id)}
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-[12.5px] font-medium transition disabled:opacity-50 ${cls} ${
                  chosen ? "ring-2 ring-warn/50" : ""
                }`}
              >
                {sending === option.id ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
                {option.label}
              </button>
            );
          })}
        </div>
      ) : null}

      {allowText ? (
        <form
          className="mt-2.5 flex gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            const value = text.trim();
            if (!value) return;
            void send({ interactionId, text: value }, "text").then(() => setText(""));
          }}
        >
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={options.length > 0 ? "Or answer in your own words…" : "Type your answer…"}
            disabled={disabled}
            className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2.5 text-[12.5px] text-ink placeholder:text-faint focus:border-warn/50 focus:outline-none"
          />
          <button
            type="submit"
            disabled={disabled || sending !== null || text.trim().length === 0}
            className="h-8 rounded-lg border border-line-strong px-3 text-[12px] text-ink transition hover:border-faint disabled:opacity-40"
          >
            {sending === "text" ? <LoaderCircle className="size-3.5 animate-spin" /> : "Answer"}
          </button>
        </form>
      ) : null}

      {submitted && sending === null ? (
        <p className="mt-2 inline-flex items-center gap-1.5 text-[11.5px] text-faint">
          <LoaderCircle className="size-3 animate-spin" /> Answer submitted — waiting for the hub to apply it.
        </p>
      ) : null}
      {error ? <p className="mt-2 text-[11.5px] text-bad">{error}</p> : null}
    </div>
  );
}
