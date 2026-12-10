"use client";

import { APPROVE_OPTION_ID, DENY_OPTION_ID } from "eve/events";
import { signInEnding, type Interaction } from "eve/react";
import { ArrowUpRight, Check, KeyRound, LoaderCircle, ShieldAlert, X } from "lucide-react";
import { useState } from "react";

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

import { approvalGranted } from "../_lib/approval";
import { JsonView } from "./ui";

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
      // "accepted" means eve took the answer; the chosen option says whether it was a yes.
      const granted = approvalGranted(interaction);
      return (
        <Confirmation
          approval={{ id: interactionId, approved: granted }}
          state="approval-responded"
          variant={granted ? "success" : "destructive"}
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
      className="animate-fade-in gap-0 rounded-lg border-warn/35 bg-warn/[0.04] p-3.5 text-foreground"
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
