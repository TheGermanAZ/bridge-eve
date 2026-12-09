"use client";

import type { ClientSessionState } from "eve/client";
import { activeTurn, openInteractions } from "eve/events";
import { useEveAgent, type EveMessage, type EveMessagePart, type EveToolPart } from "eve/react";
import {
  ArrowUp,
  Bot,
  ChevronRight,
  CircleStop,
  LoaderCircle,
  MessageSquare,
  RotateCcw,
  Sparkles,
  Wrench,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { ApprovalCard } from "./approval-card";
import { JsonView } from "./ui";

export const CHAT_PRESETS: readonly { label: string; prompt: string; hint: string }[] = [
  {
    label: "Run parallel A2A + Code Mode analysis & compliance audit",
    hint: "analyst ∥ verifier over A2A",
    prompt:
      "Run a parallel analysis and compliance audit: delegate the data analysis to the analyst over A2A (Code Mode) and, at the same time, ask the verifier over A2A to audit the result for compliance. Forward my principal on both hops, then reconcile the two answers into one report with the envelope ids you used.",
  },
  {
    label: "Discover registered A2A capabilities",
    hint: "reads Agent Cards",
    prompt:
      "Discover every registered A2A peer in the mesh. For each one, read its Agent Card and list its generated a2a_<slug> tool, its skills, and whether it is reachable right now.",
  },
  {
    label: "Governed cross-boundary delegation",
    hint: "triggers ctx.ask approval",
    prompt:
      "Delegate a task across the trust boundary to an external A2A peer. Before any data leaves the workspace, ask me for approval with ctx.ask, showing exactly which peer, which tool, and which principal will be forwarded.",
  },
];

function setSessionParam(sessionId: string | undefined) {
  const url = new URL(window.location.href);
  if (sessionId) url.searchParams.set("session", sessionId);
  else url.searchParams.delete("session");
  if (url.toString() === window.location.href) return;
  // Next.js patches window.history; going through its router would remount the page and cut off
  // the streaming reply, so call the browser's own replaceState.
  History.prototype.replaceState.call(window.history, window.history.state, "", url.toString());
}

export function HubChat({
  initialSessionId,
  focusSignal,
  peerTools,
  onTurnSettled,
}: {
  readonly initialSessionId?: string;
  readonly focusSignal: number;
  readonly peerTools: readonly string[];
  readonly onTurnSettled: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [sendError, setSendError] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const peerToolsRef = useRef(peerTools);
  useEffect(() => {
    peerToolsRef.current = peerTools;
  });

  const initialSession = useMemo<ClientSessionState | undefined>(
    () => (initialSessionId ? { sessionId: initialSessionId, streamIndex: 0 } : undefined),
    [initialSessionId],
  );

  const agent = useEveAgent({
    agent: "hub",
    initialSession,
    resume: initialSession !== undefined,
    onSessionChange: (session) => setSessionParam(session?.sessionId),
    onFinish: () => onTurnSettled(),
    // Tell the hub what the studio can see this turn; not persisted to history.
    prepareSend: (payload) => ({
      ...payload,
      clientContext: {
        surface: "protocol-mesh-studio",
        registeredPeerTools: peerToolsRef.current,
      },
    }),
  });

  const resuming = agent.status === "resuming";
  const busy = agent.status === "busy";
  const turn = activeTurn(agent.view);

  const send = useCallback(
    async (text: string) => {
      const message = text.trim();
      if (!message || resuming) return;
      setSendError(null);
      stick.current = true;
      try {
        await agent.send(message);
      } catch (error) {
        setSendError(error instanceof Error ? error.message : String(error));
      }
    },
    [agent, resuming],
  );

  // Graph/inspector "Message hub" focuses the composer.
  useEffect(() => {
    if (focusSignal > 0) input.current?.focus();
  }, [focusSignal]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [agent.messages]);

  const respond = useCallback(
    (answers: readonly { interactionId: string; optionId?: string; text?: string }[]) => agent.respond([...answers]),
    [agent],
  );

  // Every interaction rendered inline is tracked; anything left over (e.g. relayed from a child
  // agent) goes to the tray above the composer so a waiting turn can never strand.
  const renderedInteractionIds = new Set<string>();
  for (const message of agent.messages) {
    for (const part of message.parts) {
      if (part.type === "interaction") renderedInteractionIds.add(part.interactionId);
      if (part.type === "tool" && part.interaction) renderedInteractionIds.add(part.interaction.interactionId);
    }
  }
  const strayInteractions = openInteractions(agent.view).filter((i) => !renderedInteractionIds.has(i.interactionId));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="scroll-quiet min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4"
      >
        {agent.messages.length === 0 ? (
          <EmptyChat resuming={resuming} onPreset={(p) => void send(p)} disabled={resuming} />
        ) : (
          agent.messages.map((message) => (
            <MessageView key={message.id} message={message} disabled={resuming} onRespond={respond} />
          ))
        )}
        {busy && turn && !strayInteractions.length ? (
          <p className="inline-flex items-center gap-2 pl-8 text-[11.5px] text-faint">
            <LoaderCircle className="size-3 animate-spin" /> hub is coordinating…
          </p>
        ) : null}
      </div>

      {strayInteractions.length > 0 ? (
        <div className="scroll-quiet max-h-[45%] space-y-2 overflow-y-auto border-t border-warn/25 bg-warn/[0.03] p-3">
          {strayInteractions.map((interaction) => (
            <ApprovalCard
              key={interaction.interactionId}
              interaction={interaction}
              disabled={resuming}
              onRespond={respond}
            />
          ))}
        </div>
      ) : null}

      <div className="border-t border-line p-3">
        {agent.messages.length > 0 ? (
          <div className="scroll-quiet mb-2 flex gap-1.5 overflow-x-auto pb-0.5">
            {CHAT_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                disabled={resuming}
                onClick={() => void send(preset.prompt)}
                title={preset.prompt}
                className="shrink-0 rounded-full border border-line bg-raised px-2.5 py-1 text-[11px] text-muted transition hover:border-line-strong hover:text-ink disabled:opacity-40"
              >
                {preset.label}
              </button>
            ))}
          </div>
        ) : null}

        {agent.error || sendError ? (
          <p role="alert" className="mb-2 rounded-lg border border-bad/30 bg-bad/5 px-2.5 py-1.5 text-[11.5px] text-bad">
            {sendError ?? agent.error?.message}
          </p>
        ) : null}

        <form
          onSubmit={(event) => {
            event.preventDefault();
            const text = draft;
            setDraft("");
            void send(text);
          }}
          className="flex items-end gap-2 rounded-xl border border-line bg-canvas p-1.5 transition focus-within:border-line-strong focus-within:ring-2 focus-within:ring-p-a2a/15"
        >
          <textarea
            ref={input}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
            rows={1}
            disabled={resuming}
            placeholder={
              resuming ? "Catching up on this session…" : busy ? "Steer the running turn…" : "Ask the hub to coordinate the mesh…"
            }
            className="max-h-36 min-h-9 flex-1 resize-none bg-transparent px-2 py-2 text-[13px] text-ink [field-sizing:content] placeholder:text-faint focus:outline-none disabled:opacity-60"
          />
          {turn ? (
            <button
              type="button"
              onClick={() => void agent.cancel()}
              aria-label="Stop the running turn"
              title="Stop"
              className="inline-flex size-9 items-center justify-center rounded-lg border border-line-strong text-muted transition hover:border-bad/50 hover:text-bad"
            >
              <CircleStop className="size-4" />
            </button>
          ) : null}
          <button
            type="submit"
            disabled={resuming || draft.trim().length === 0}
            aria-label="Send"
            className="inline-flex size-9 items-center justify-center rounded-lg bg-ink text-canvas transition hover:bg-white disabled:opacity-30"
          >
            <ArrowUp className="size-4" />
          </button>
        </form>
        <div className="mt-1.5 flex items-center gap-2 px-1 font-mono text-[10.5px] text-faint">
          <StatusDot status={agent.status} />
          <span>{agent.status}</span>
          {agent.session ? (
            <span className="truncate" title={agent.session.sessionId}>
              · {agent.session.sessionId.slice(0, 14)}…
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => {
              agent.newSession();
              setSessionParam(undefined);
              setSendError(null);
              input.current?.focus();
            }}
            className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-faint transition hover:bg-raised hover:text-ink"
          >
            <RotateCcw className="size-3" /> new session
          </button>
        </div>
      </div>
    </div>
  );
}

function StatusDot({ status }: { readonly status: string }) {
  const color = status === "idle" ? "bg-ok" : status === "busy" ? "bg-p-a2a" : "bg-warn";
  return <span className={`size-1.5 rounded-full ${color} ${status === "idle" ? "" : "animate-pulse"}`} />;
}

function EmptyChat({
  resuming,
  disabled,
  onPreset,
}: {
  readonly resuming: boolean;
  readonly disabled: boolean;
  readonly onPreset: (prompt: string) => void;
}) {
  if (resuming) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-[12px] text-faint">
        <LoaderCircle className="size-3.5 animate-spin" /> Replaying the saved hub session…
      </div>
    );
  }
  return (
    <div className="flex h-full flex-col justify-center gap-4 py-4">
      <div className="flex items-center gap-2.5">
        <span className="rounded-lg border border-line bg-raised p-2 text-p-a2a">
          <Sparkles className="size-4" />
        </span>
        <div>
          <p className="text-[13.5px] font-medium">Hub coordinator</p>
          <p className="text-[12px] text-muted">
            Streams over <code className="font-mono text-[11px]">/eve/hub/v1</code> and fans out across the mesh.
          </p>
        </div>
      </div>
      <div className="space-y-1.5">
        {CHAT_PRESETS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            disabled={disabled}
            onClick={() => onPreset(preset.prompt)}
            className="group flex w-full items-center gap-3 rounded-lg border border-line bg-raised/50 px-3 py-2.5 text-left transition hover:border-line-strong hover:bg-raised disabled:opacity-40"
          >
            <MessageSquare className="size-3.5 shrink-0 text-faint group-hover:text-p-a2a" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[12.5px] text-ink">{preset.label}</span>
              <span className="block font-mono text-[10.5px] text-faint">{preset.hint}</span>
            </span>
            <ChevronRight className="size-3.5 text-faint transition group-hover:translate-x-0.5 group-hover:text-ink" />
          </button>
        ))}
      </div>
    </div>
  );
}

type Respond = (answers: readonly { interactionId: string; optionId?: string; text?: string }[]) => Promise<unknown>;

function MessageView({
  message,
  disabled,
  onRespond,
}: {
  readonly message: EveMessage;
  readonly disabled: boolean;
  readonly onRespond: Respond;
}) {
  if (message.role === "user") {
    const text = message.parts.map((p) => (p.type === "text" ? p.text : "")).join("");
    return (
      <div className="flex justify-end">
        <div
          className={`max-w-[85%] rounded-2xl rounded-br-md bg-raised px-3.5 py-2 text-[13px] leading-relaxed whitespace-pre-wrap text-ink ring-1 ring-line ${
            message.metadata?.status === "submitted" ? "opacity-70" : ""
          } ${message.metadata?.status === "failed" ? "ring-bad/50" : ""}`}
        >
          {text}
          {message.metadata?.status === "failed" ? (
            <span className="mt-1 block text-[11px] text-bad">Failed to send</span>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="flex gap-2.5">
      <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md border border-line bg-raised text-p-a2a">
        <Bot className="size-3.5" />
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        {message.parts.map((part, index) => (
          <PartView key={partKey(part, index)} part={part} disabled={disabled} onRespond={onRespond} />
        ))}
      </div>
    </div>
  );
}

function partKey(part: EveMessagePart, index: number): string {
  if (part.type === "tool") return `tool:${part.callId}`;
  if (part.type === "interaction") return `ix:${part.interactionId}`;
  if ((part.type === "text" || part.type === "reasoning") && part.id) return `${part.type}:${part.id}`;
  return `${part.type}:${index}`;
}

function PartView({
  part,
  disabled,
  onRespond,
}: {
  readonly part: EveMessagePart;
  readonly disabled: boolean;
  readonly onRespond: Respond;
}): ReactNode {
  switch (part.type) {
    case "text":
      return (
        <p className="text-[13px] leading-relaxed whitespace-pre-wrap text-ink/95">
          {part.text}
          {part.state === "streaming" ? (
            <span className="ml-0.5 inline-block h-3.5 w-1.5 translate-y-0.5 animate-pulse bg-p-a2a/70" />
          ) : null}
        </p>
      );
    case "reasoning":
      return (
        <details className="group rounded-lg border border-line/70 bg-canvas/60 px-2.5 py-1.5">
          <summary className="cursor-pointer list-none text-[11px] text-faint select-none group-open:mb-1">
            <ChevronRight className="mr-1 inline size-3 transition-transform group-open:rotate-90" />
            {part.state === "streaming" ? "Reasoning…" : "Reasoning"}
          </summary>
          <p className="text-[12px] leading-relaxed whitespace-pre-wrap text-muted">{part.text}</p>
        </details>
      );
    case "file":
      return (
        <p className="font-mono text-[11.5px] text-muted">
          📎 {part.filename ?? part.mediaType}
        </p>
      );
    case "interaction":
      return <ApprovalCard interaction={part} disabled={disabled} onRespond={onRespond} />;
    case "tool":
      return part.hidden ? null : <ToolCall part={part} disabled={disabled} onRespond={onRespond} />;
  }
}

const CALL_TONE: Record<string, string> = {
  completed: "text-ok",
  failed: "text-bad",
  rejected: "text-bad",
  cancelled: "text-faint",
  approval: "text-warn",
  blocked: "text-warn",
  running: "text-p-a2a",
  requested: "text-muted",
  streaming: "text-muted",
};

function ToolCall({
  part,
  disabled,
  onRespond,
}: {
  readonly part: EveToolPart;
  readonly disabled: boolean;
  readonly onRespond: Respond;
}) {
  const [open, setOpen] = useState(false);
  const isA2A = part.name.startsWith("a2a_");
  const live = part.state === "running" || part.state === "streaming" || part.state === "requested";
  return (
    <div className="space-y-2">
      <div className="overflow-hidden rounded-lg border border-line bg-canvas/70">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left hover:bg-raised/50"
        >
          {live ? (
            <LoaderCircle className="size-3 animate-spin text-p-a2a" />
          ) : (
            <Wrench className={`size-3 ${CALL_TONE[part.state] ?? "text-muted"}`} />
          )}
          <span className={`font-mono text-[11.5px] ${isA2A ? "text-p-a2a" : "text-ink"}`}>{part.name}</span>
          {part.label && part.label !== part.name ? (
            <span className="truncate text-[11.5px] text-faint">{part.label}</span>
          ) : null}
          <span className={`ml-auto font-mono text-[10px] ${CALL_TONE[part.state] ?? "text-muted"}`}>{part.state}</span>
          <ChevronRight className={`size-3 text-faint transition-transform ${open ? "rotate-90" : ""}`} />
        </button>
        {open ? (
          <div className="space-y-2 border-t border-line p-2.5">
            {part.state === "streaming" ? (
              <pre className="font-mono text-[11px] whitespace-pre-wrap text-muted">{part.inputText}</pre>
            ) : (
              <>
                {part.input !== undefined ? (
                  <div>
                    <p className="mb-1 text-[10px] tracking-wider text-faint uppercase">input</p>
                    <JsonView value={part.input} maxHeight="10rem" />
                  </div>
                ) : null}
                {part.output !== undefined ? (
                  <div>
                    <p className="mb-1 text-[10px] tracking-wider text-faint uppercase">output</p>
                    <JsonView value={part.output} maxHeight="14rem" />
                  </div>
                ) : null}
                {part.error ? <p className="text-[11.5px] text-bad">{part.error.message}</p> : null}
              </>
            )}
          </div>
        ) : null}
      </div>
      {part.interaction ? (
        <ApprovalCard interaction={part.interaction} disabled={disabled} onRespond={onRespond} />
      ) : null}
    </div>
  );
}
