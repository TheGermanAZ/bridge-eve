"use client";

import type { ClientSessionState } from "eve/client";
import { activeTurn, openInteractions } from "eve/events";
import { useEveAgent, type EveMessage, type EveMessagePart, type EveToolPart } from "eve/react";
import { ArrowUp, Bot, ChevronRight, CircleStop, LoaderCircle, MessageSquare, Network, RotateCcw, Sparkles } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { StickToBottomContext } from "use-stick-to-bottom";

import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import { Message, MessageAvatar, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { Reasoning, ReasoningContent, ReasoningTrigger } from "@/components/ai-elements/reasoning";
import { Shimmer } from "@/components/ai-elements/shimmer";
import { Suggestion, Suggestions } from "@/components/ai-elements/suggestion";
import { Task, TaskContent, TaskItem, TaskTrigger } from "@/components/ai-elements/task";
import {
  getStatusBadge,
  mapEveToolState,
  Tool,
  ToolContent,
  ToolHeader,
  ToolInput,
  ToolOutput,
} from "@/components/ai-elements/tool";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

import { extractJsonRenderSpecs } from "../_lib/gen-ui";
import { ApprovalCard } from "./approval-card";
import { GenUiRenderer } from "./gen-ui-renderer";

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
  const conversation = useRef<StickToBottomContext>(null);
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
      // Sending re-pins the conversation to the newest message, even if the reader scrolled up.
      void conversation.current?.scrollToBottom();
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
      <Conversation className="min-h-0" contextRef={conversation}>
        <ConversationContent className="gap-4 px-4 py-4" scrollClassName="scroll-quiet">
          {agent.messages.length === 0 ? (
            <EmptyChat resuming={resuming} onPreset={(p) => void send(p)} disabled={resuming} />
          ) : (
            agent.messages.map((message) => (
              <MessageView key={message.id} message={message} disabled={resuming} onRespond={respond} />
            ))
          )}
          {busy && turn && !strayInteractions.length ? (
            <p className="inline-flex items-center gap-2 pl-8 text-[11.5px] text-faint">
              <LoaderCircle className="size-3 animate-spin" />
              <Shimmer as="span" duration={1.6}>
                hub is coordinating…
              </Shimmer>
            </p>
          ) : null}
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>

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
          <Suggestions className="mb-2">
            {CHAT_PRESETS.map((preset) => (
              <Suggestion
                key={preset.label}
                suggestion={preset.prompt}
                disabled={resuming}
                onClick={(prompt) => void send(prompt)}
                title={preset.prompt}
                className="text-[11px]"
              >
                {preset.label}
              </Suggestion>
            ))}
          </Suggestions>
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
          <Textarea
            ref={input}
            aria-label="Message the hub"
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
            className="max-h-36 flex-1 resize-none border-0 bg-transparent px-2 focus-visible:ring-0"
          />
          {turn ? (
            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={() => void agent.cancel()}
              aria-label="Stop the running turn"
              title="Stop"
              className="size-9 rounded-lg hover:border-bad/50 hover:text-bad"
            >
              <CircleStop className="size-4" />
            </Button>
          ) : null}
          <Button
            type="submit"
            size="icon"
            disabled={resuming || draft.trim().length === 0}
            aria-label="Send"
            className="size-9 rounded-lg disabled:opacity-30"
          >
            <ArrowUp className="size-4" />
          </Button>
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
      <div className="flex h-full items-center justify-center gap-2 py-10 text-[12px] text-faint">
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
          <p className="text-[12px] text-muted-foreground">
            Streams over <code className="font-mono text-[11px]">/eve/hub/v1</code> and fans out across the mesh.
          </p>
        </div>
      </div>
      <div className="space-y-1.5">
        {CHAT_PRESETS.map((preset) => (
          <Suggestion
            key={preset.label}
            suggestion={preset.prompt}
            disabled={disabled}
            onClick={onPreset}
            variant="ghost"
            className="group h-auto w-full justify-start gap-3 rounded-lg border border-line bg-raised/50 px-3 py-2.5 text-left whitespace-normal hover:border-line-strong hover:bg-raised"
          >
            <MessageSquare className="size-3.5 shrink-0 text-faint group-hover:text-p-a2a" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[12.5px] text-ink">{preset.label}</span>
              <span className="block font-mono text-[10.5px] text-faint">{preset.hint}</span>
            </span>
            <ChevronRight className="size-3.5 text-faint transition group-hover:translate-x-0.5 group-hover:text-ink" />
          </Suggestion>
        ))}
      </div>
    </div>
  );
}

type Respond = (answers: readonly { interactionId: string; optionId?: string; text?: string }[]) => Promise<unknown>;

function isA2ACall(part: EveMessagePart): part is EveToolPart {
  return part.type === "tool" && !part.hidden && part.name.startsWith("a2a_");
}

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
    const status = message.metadata?.status;
    return (
      <Message from="user">
        <MessageContent
          className={`whitespace-pre-wrap ${status === "submitted" ? "opacity-70" : ""} ${
            status === "failed" ? "ring-bad/50" : ""
          }`}
        >
          {text}
          {status === "failed" ? <span className="block text-[11px] text-bad">Failed to send</span> : null}
        </MessageContent>
      </Message>
    );
  }

  // A2A calls the model made in the same step ran in parallel; show them as one federation task.
  const parallelSteps = new Map<number, EveToolPart[]>();
  for (const part of message.parts) {
    if (!isA2ACall(part)) continue;
    const group = parallelSteps.get(part.stepIndex) ?? [];
    group.push(part);
    parallelSteps.set(part.stepIndex, group);
  }
  for (const [step, group] of parallelSteps) if (group.length < 2) parallelSteps.delete(step);

  const rendered: ReactNode[] = [];
  const shownSteps = new Set<number>();
  message.parts.forEach((part, index) => {
    if (isA2ACall(part) && parallelSteps.has(part.stepIndex)) {
      if (shownSteps.has(part.stepIndex)) return;
      shownSteps.add(part.stepIndex);
      rendered.push(
        <FederationTask
          key={`task:${part.stepIndex}`}
          hops={parallelSteps.get(part.stepIndex)!}
          disabled={disabled}
          onRespond={onRespond}
        />,
      );
      return;
    }
    rendered.push(<PartView key={partKey(part, index)} part={part} disabled={disabled} onRespond={onRespond} />);
  });

  return (
    <Message from="assistant">
      <MessageAvatar>
        <Bot className="size-3.5" />
      </MessageAvatar>
      <MessageContent variant="flat" className="space-y-0">
        {rendered}
      </MessageContent>
    </Message>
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
      return <AssistantText text={part.text} streaming={part.state === "streaming"} />;
    case "reasoning":
      return (
        <Reasoning isStreaming={part.state === "streaming"} defaultOpen={part.state === "streaming"}>
          <ReasoningTrigger />
          <ReasoningContent>{part.text}</ReasoningContent>
        </Reasoning>
      );
    case "file":
      return <p className="font-mono text-[11.5px] text-muted-foreground">📎 {part.filename ?? part.mediaType}</p>;
    case "interaction":
      return <ApprovalCard interaction={part} disabled={disabled} onRespond={onRespond} />;
    case "tool":
      return part.hidden ? null : <ToolCall part={part} disabled={disabled} onRespond={onRespond} />;
  }
}

/** Markdown through Streamdown, with any ```json-render fences rendered as live shadcn UI. */
function AssistantText({ text, streaming }: { readonly text: string; readonly streaming: boolean }) {
  const { markdown, specs, pending } = useMemo(() => extractJsonRenderSpecs(text), [text]);
  return (
    <>
      {markdown ? <MessageResponse isAnimating={streaming}>{markdown}</MessageResponse> : null}
      {specs.map((spec, index) => (
        <GenUiRenderer key={index} spec={spec} className="rounded-lg" />
      ))}
      {pending ? (
        <p className="inline-flex items-center gap-1.5 text-[11.5px] text-faint">
          <LoaderCircle className="size-3 animate-spin" /> rendering generated UI…
        </p>
      ) : null}
    </>
  );
}

function ToolCall({
  part,
  disabled,
  onRespond,
}: {
  readonly part: EveToolPart;
  readonly disabled: boolean;
  readonly onRespond: Respond;
}) {
  const isA2A = part.name.startsWith("a2a_");
  return (
    <div className="space-y-2">
      <Tool>
        <ToolHeader
          type={`tool-${part.name}`}
          title={part.name}
          subtitle={part.label && part.label !== part.name ? part.label : undefined}
          state={mapEveToolState(part.state)}
          stateLabel={part.state}
          titleClassName={isA2A ? "text-p-a2a" : undefined}
        />
        <ToolContent>
          {part.state === "streaming" ? (
            <pre className="font-mono text-[11px] whitespace-pre-wrap text-muted-foreground">{part.inputText}</pre>
          ) : (
            <>
              {part.input !== undefined ? <ToolInput input={part.input} /> : null}
              <ToolOutput output={part.output} errorText={part.error?.message} />
            </>
          )}
        </ToolContent>
      </Tool>
      {part.interaction ? (
        <ApprovalCard interaction={part.interaction} disabled={disabled} onRespond={onRespond} />
      ) : null}
    </div>
  );
}

/** Two or more A2A hops issued in one model step: the hub's parallel federation fan-out. */
function FederationTask({
  hops,
  disabled,
  onRespond,
}: {
  readonly hops: readonly EveToolPart[];
  readonly disabled: boolean;
  readonly onRespond: Respond;
}) {
  const done = hops.filter((h) => h.state === "completed").length;
  const peers = hops.map((h) => h.name.replace(/^a2a_/, "")).join(" ∥ ");
  const settled = hops.every((h) => h.state !== "streaming" && h.state !== "requested" && h.state !== "running");
  return (
    <Task defaultOpen>
      <TaskTrigger
        title={`Parallel A2A federation · ${peers}`}
        icon={<Network className="size-3.5 text-p-a2a" />}
        meta={
          <span className="font-mono text-[10.5px] text-faint">
            {done}/{hops.length} {settled ? "settled" : "in flight"}
          </span>
        }
      />
      <TaskContent>
        {hops.map((hop) => (
          <TaskItem key={hop.callId} className="space-y-1.5">
            <div className="flex items-center gap-2">
              <span className="font-mono text-[11px] text-p-a2a">{hop.name}</span>
              {getStatusBadge(mapEveToolState(hop.state), hop.state)}
            </div>
            <ToolCall part={hop} disabled={disabled} onRespond={onRespond} />
          </TaskItem>
        ))}
      </TaskContent>
    </Task>
  );
}
