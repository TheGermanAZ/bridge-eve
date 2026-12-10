"use client";

import { APPROVE_OPTION_ID, DENY_OPTION_ID } from "eve/events";
import { signInEnding, type Interaction } from "eve/react";
import { track } from "@vercel/analytics";
import { ArrowUpRight, Check, KeyRound, LoaderCircle, RotateCcw, ShieldAlert, ShieldCheck, ShieldX, X } from "lucide-react";
import { useState, type CSSProperties } from "react";

import {
  Confirmation,
  ConfirmationAccepted,
  ConfirmationAction,
  ConfirmationActions,
  ConfirmationRejected,
  ConfirmationRequest,
  ConfirmationTitle,
} from "@/components/ai-elements/confirmation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

import { JsonView, ProtocolBadge, studioButton, studioButtonSm } from "./ui";

type Answer = { interactionId: string; optionId?: string; text?: string };

const OUTCOME_COPY: Record<string, { label: string; tone: string }> = {
  accepted: { label: "Approved", tone: "text-ok border-ok/30 bg-ok/5" },
  declined: { label: "Declined", tone: "text-bad border-bad/30 bg-bad/5" },
  withdrawn: { label: "Withdrawn", tone: "text-muted-foreground border-line bg-raised" },
  interrupted: { label: "Interrupted", tone: "text-muted-foreground border-line bg-raised" },
  abandoned: { label: "Abandoned", tone: "text-muted-foreground border-line bg-raised" },
  expired: { label: "Expired", tone: "text-warn border-warn/30 bg-warn/5" },
  invalid: { label: "Invalid answer", tone: "text-bad border-bad/30 bg-bad/5" },
  failed: { label: "Failed", tone: "text-bad border-bad/30 bg-bad/5" },
};

const OPTION_VARIANT = {
  primary: "default",
  danger: "destructive",
  default: "outline",
} as const;

/**
 * Inline card for a `ctx.ask` approval or question, built on AI Elements' Confirmation. The
 * interaction stays `open` until eve decides it, not when we submit, so a refused answer leaves
 * the card answerable again.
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
        <p className="rounded-lg border border-line bg-raised px-3 py-2 text-[12px] text-muted-foreground">
          {name}: {signInEnding(outcome)}.
        </p>
      );
    }
    return (
      <Alert variant="warning">
        <KeyRound />
        <AlertTitle className="text-ink">Sign in to {name}</AlertTitle>
        <AlertDescription>
          <p>{signIn?.instructions ?? request.prompt}</p>
          {signIn?.userCode ? (
            <code className="inline-block rounded bg-canvas px-2 py-1 font-mono text-[13px] tracking-widest text-ink">
              {signIn.userCode}
            </code>
          ) : null}
          {signIn?.url ? (
            <a
              href={signIn.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-[12px] text-p-a2a hover:underline"
            >
              Open sign-in <ArrowUpRight className="size-3" />
            </a>
          ) : null}
        </AlertDescription>
      </Alert>
    );
  }

  const title = request.title ?? request.prompt;

  if (status === "settled") {
    // Approvals answered yes/no read through Confirmation's accepted/rejected states.
    if (outcome === "accepted" || outcome === "declined") {
      return (
        <Confirmation
          approval={{ id: interactionId, approved: outcome === "accepted" }}
          state="approval-responded"
          variant={outcome === "accepted" ? "success" : "destructive"}
          className="flex-row items-center gap-2 py-2"
        >
          <ConfirmationAccepted>
            <Check className="size-3.5 shrink-0" />
            <span className="font-medium">Approved</span>
          </ConfirmationAccepted>
          <ConfirmationRejected>
            <X className="size-3.5 shrink-0" />
            <span className="font-medium">Declined</span>
          </ConfirmationRejected>
          <span className="truncate text-muted-foreground">{title}</span>
          {answer?.text ? <span className="truncate text-muted-foreground">“{answer.text}”</span> : null}
        </Confirmation>
      );
    }
    const copy = OUTCOME_COPY[outcome ?? ""] ?? {
      label: outcome ?? "Settled",
      tone: "text-muted-foreground border-line bg-raised",
    };
    return (
      <div className={cn("flex items-center gap-2 rounded-lg border px-3 py-2 text-[12px]", copy.tone)}>
        <span className="font-medium">{copy.label}</span>
        <span className="truncate text-muted-foreground">{title}</span>
        {answer?.text ? <span className="truncate text-muted-foreground">“{answer.text}”</span> : null}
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
    <Confirmation
      approval={{ id: interactionId }}
      state="approval-requested"
      variant="warning"
      role="group"
      aria-label={isApproval ? "Approval required" : "Question from the hub"}
      className="animate-fade-in gap-0 rounded-xl border-warn/35 bg-gradient-to-b from-warn/[0.07] to-transparent p-3.5 text-foreground"
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 rounded-md bg-warn/15 p-1 text-warn">
          <ShieldAlert className="size-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-semibold text-warn">
            {isApproval ? "Approval required by ctx.ask" : request.kind === "budget" ? "Budget check" : "Question from ctx.ask"}
          </p>
          <ConfirmationTitle className="mt-0.5 block text-[13px] font-medium text-ink">{title}</ConfirmationTitle>
          {request.title ? (
            <p className="mt-0.5 text-[12px] leading-relaxed text-muted-foreground">{request.prompt}</p>
          ) : null}
        </div>
      </div>

      <ConfirmationRequest>
        {call ? (
          <div className="mt-2.5">
            <p className="mb-1 font-mono text-[12px] text-ink-3">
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
      </ConfirmationRequest>

      {options.length > 0 ? (
        <ConfirmationActions className="mt-3">
          {options.map((option) => {
            const chosen = answer?.optionId === option.id;
            return (
              <ConfirmationAction
                key={option.id}
                title={option.description}
                variant={OPTION_VARIANT[option.style ?? "default"]}
                size="default"
                disabled={disabled || sending !== null}
                onClick={() => void send({ interactionId, optionId: option.id }, option.id)}
                className={cn("rounded-lg", chosen && "ring-2 ring-warn/50")}
              >
                {sending === option.id ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
                {option.label}
              </ConfirmationAction>
            );
          })}
        </ConfirmationActions>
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
          <Input
            aria-label="Your answer"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={options.length > 0 ? "Or answer in your own words" : "Type your answer"}
            disabled={disabled}
            className="rounded-lg focus-visible:border-warn/50 focus-visible:ring-warn/20"
          />
          <Button
            type="submit"
            variant="outline"
            disabled={disabled || sending !== null || text.trim().length === 0}
            className="rounded-lg"
          >
            {sending === "text" ? <LoaderCircle className="size-3.5 animate-spin" /> : "Answer"}
          </Button>
        </form>
      ) : null}

      {submitted && sending === null ? (
        <p className="mt-2 inline-flex items-center gap-1.5 text-[11.5px] text-faint">
          <LoaderCircle className="size-3 animate-spin" /> Answer submitted. Waiting for the hub to apply it.
        </p>
      ) : null}
      {error ? <p className="mt-2 text-[11.5px] text-bad">{error}</p> : null}
    </Confirmation>
  );
}

export const GOVERNANCE_ID = "governance-approval";
const GOVERNANCE_TITLE_ID = "governance-approval-title";

/** Scrolls the cross-boundary approval card into view and moves focus to its heading. */
export function focusGovernanceApproval(): void {
  const card = document.getElementById(GOVERNANCE_ID);
  if (!card) return;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  card.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "nearest" });
  document.getElementById(GOVERNANCE_TITLE_ID)?.focus({ preventScroll: true });
}

/** Inline stand-in for an open approval in the transcript: the decision itself lives in the card. */
export function ApprovalPointer({ interaction }: { readonly interaction: Interaction }) {
  const title = interaction.request.title ?? interaction.request.prompt;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-warn px-2.5 py-1.5 text-[12.5px]">
      <ShieldAlert className="size-3.5 shrink-0 text-warn" />
      <span className="min-w-0 flex-1 truncate text-ink-2">
        <span className="font-semibold text-warn">Held at ctx.ask.</span> {title}
      </span>
      <button type="button" onClick={focusGovernanceApproval} className={cn(studioButton, studioButtonSm)}>
        Review approval
      </button>
    </div>
  );
}

export type GovernanceState = "idle" | "held" | "fwd" | "denied";

export function governanceStateOf(pending: Interaction | undefined, latest: Interaction | undefined): GovernanceState {
  if (pending) return "held";
  if (latest?.outcome === "accepted") return "fwd";
  if (latest?.outcome === "declined") return "denied";
  return "idle";
}

/** `a2a_ext_risk_auditor` -> `ext_risk_auditor`; the peer the gated hop is headed to. */
function peerOf(interaction: Interaction | undefined): string | null {
  const name = interaction?.call?.name;
  return name ? name.replace(/^a2a_/, "") : null;
}

function tint(color: string, pct: number): CSSProperties {
  const mix = `color-mix(in srgb, ${color} ${pct}%, transparent)`;
  return { borderColor: color, backgroundImage: `linear-gradient(${mix}, ${mix})` };
}

/**
 * The cross-boundary governance card. When the hub raises a `ctx.ask` approval before a hop leaves
 * the workspace trust zone, this is where a person decides: Approve forwarding or Deny, answered
 * through eve's `respond` (the same mutation the inline card used). Settled decisions stay visible
 * until the next ask; with nothing pending it explains what will land here.
 */
export function GovernanceApproval({
  pending,
  latest,
  disabled,
  onRespond,
  onRunGoverned,
}: {
  readonly pending: Interaction | undefined;
  readonly latest: Interaction | undefined;
  readonly disabled: boolean;
  readonly onRespond: (answers: readonly Answer[]) => Promise<unknown>;
  readonly onRunGoverned: () => void;
}) {
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const state = governanceStateOf(pending, latest);
  const subject = pending ?? latest;
  const peer = peerOf(subject);

  async function decide(optionId: string, decision: "approve" | "deny" | "other") {
    if (!pending) return;
    setSending(optionId);
    setError(null);
    try {
      await onRespond([{ interactionId: pending.interactionId, optionId }]);
      track("approval_decided", { decision, tool: pending.call?.name ?? null });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(null);
    }
  }

  const color = state === "fwd" ? "var(--ok)" : state === "denied" ? "var(--deny)" : state === "held" ? "var(--warn)" : "var(--line-2)";
  const Icon = state === "fwd" ? ShieldCheck : state === "denied" ? ShieldX : ShieldAlert;
  const iconTone = state === "fwd" ? "text-ok" : state === "denied" ? "text-bad" : state === "held" ? "text-warn" : "text-ink-3";

  const title =
    state === "held"
      ? `Forward your identity to ${peer ?? "an external peer"}?`
      : state === "fwd"
        ? `Forwarding approved${peer ? ` for ${peer}` : ""}`
        : state === "denied"
          ? `Forwarding denied${peer ? ` for ${peer}` : ""}`
          : "No hop is waiting at the ctx.ask gate";

  const options =
    pending?.request.options && pending.request.options.length > 0
      ? pending.request.options
      : [
          { id: APPROVE_OPTION_ID, label: "Approve forwarding", style: "primary" as const },
          { id: DENY_OPTION_ID, label: "Deny", style: "danger" as const },
        ];

  return (
    <section
      id={GOVERNANCE_ID}
      role="group"
      aria-labelledby={GOVERNANCE_TITLE_ID}
      className="scroll-mt-4 rounded-lg border bg-panel p-3 shadow-panel"
      style={tint(color, state === "idle" ? 0 : 9)}
    >
      <div className="flex items-start gap-2.5">
        <Icon className={cn("size-[30px] shrink-0", iconTone)} strokeWidth={1.6} aria-hidden />
        <div className="min-w-0">
          <h2 id={GOVERNANCE_TITLE_ID} tabIndex={-1} className="text-[15px] leading-tight font-semibold outline-none">
            {title}
          </h2>
          <p className="mt-0.5 text-[13px] text-ink-2">
            {state === "idle"
              ? "Cross-boundary governance. Before any hop leaves the workspace trust zone, the hub asks with ctx.ask and the decision lands here."
              : (subject?.request.title ? subject.request.prompt : null) ??
                "The hub asked with ctx.ask before this hop leaves the workspace trust zone."}
          </p>
        </div>
      </div>

      {subject && state !== "idle" ? (
        <dl className="mt-2.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px]">
          {subject.call ? (
            <>
              <dt className="text-ink-3">Tool</dt>
              <dd className="font-mono text-[12px] [overflow-wrap:anywhere]">{subject.call.name}</dd>
            </>
          ) : null}
          {peer ? (
            <>
              <dt className="text-ink-3">Peer</dt>
              <dd className="flex flex-wrap items-center gap-2">
                {peer} <ProtocolBadge protocol="remote-eve" />
              </dd>
            </>
          ) : null}
          <dt className="text-ink-3">Principal</dt>
          <dd>{state === "denied" ? "Withheld. Nothing left the trust zone." : "Your signed-in identity, forwarded over OIDC"}</dd>
          <dt className="text-ink-3">Request</dt>
          <dd className="[overflow-wrap:anywhere]">{subject.request.title ?? subject.request.prompt}</dd>
        </dl>
      ) : null}

      {pending?.call?.input !== undefined ? (
        <div className="mt-2">
          <JsonView value={pending.call.input} label="Data that would leave the workspace" />
        </div>
      ) : null}

      {state === "held" ? (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {options.map((option) => {
            const approve = option.style === "primary" || option.id === APPROVE_OPTION_ID;
            const deny = option.style === "danger" || option.id === DENY_OPTION_ID;
            return (
              <button
                key={option.id}
                type="button"
                title={option.description}
                disabled={disabled || sending !== null}
                data-agent-confirm=""
                onClick={() => void decide(option.id, approve ? "approve" : deny ? "deny" : "other")}
                className={cn(
                  studioButton,
                  approve && "border-ok bg-ok text-on-ok hover:border-ok hover:bg-ok/90",
                  deny && "border-bad text-bad",
                )}
              >
                {sending === option.id ? <LoaderCircle className="animate-spin" /> : approve ? <Check /> : deny ? <X /> : null}
                {option.label}
              </button>
            );
          })}
        </div>
      ) : state === "idle" ? (
        <div className="mt-2.5">
          <button type="button" disabled={disabled} onClick={onRunGoverned} className={cn(studioButton, studioButtonSm)}>
            <ShieldAlert /> Try a governed delegation
          </button>
        </div>
      ) : (
        <p role="status" className={cn("mt-2 text-[13px] font-semibold", state === "fwd" ? "text-ok" : "text-bad")}>
          {state === "fwd"
            ? "Approved. The hop runs with your identity attached."
            : "Denied. The hop was blocked at the gate and no identity left the trust zone."}
        </p>
      )}
      {state !== "held" && state !== "idle" ? (
        <p className="mt-1 inline-flex items-center gap-1.5 text-[12px] text-ink-3">
          <RotateCcw className="size-3" /> The next ctx.ask from the hub replaces this decision.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-2 text-[12.5px] text-bad">
          {error}
        </p>
      ) : null}
    </section>
  );
}
