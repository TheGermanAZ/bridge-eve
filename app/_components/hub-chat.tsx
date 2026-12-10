"use client";

import type { ClientSessionState } from "eve/client";
import { activeTurn, openInteractions } from "eve/events";
import { useEveAgent, type EveMessage, type EveMessagePart, type EveToolPart, type Interaction } from "eve/react";
import { track } from "@vercel/analytics";
import { Bot, CircleStop, LoaderCircle, Network, Paperclip, RotateCcw, SendHorizontal, User } from "lucide-react";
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
import { cn } from "@/lib/utils";

import { extractJsonRenderSpecs } from "../_lib/gen-ui";
import {
  ApprovalCard,
  ApprovalPointer,
  GovernanceApproval,
  governanceStateOf,
  type GovernanceState,
} from "./approval-card";
import { GenUiRenderer } from "./gen-ui-renderer";
import { Panel } from "./ui";

export const CHAT_PRESETS: readonly { id: string; label: string; prompt: string; hint: string }[] = [
  {
    id: "parallel",
    label: "Run parallel analysis and compliance audit",
    hint: "analyst and verifier",
    prompt:
      "Run a parallel analysis and compliance audit: delegate the data analysis to the analyst over A2A (Code Mode) and, at the same time, ask the verifier over A2A to audit the result for compliance. Forward my principal on both hops, then reconcile the two answers into one report with the envelope ids you used.",
  },
  {
    id: "discover",
    label: "Discover registered A2A capabilities",
    hint: "reads Agent Cards",
    prompt:
      "Discover every registered A2A peer in the mesh. For each one, read its Agent Card and list its generated a2a_<slug> tool, its skills, and whether it is reachable right now.",
  },
  {
    id: "governed",
    label: "Governed cross-boundary delegation",
    hint: "asks via ctx.ask",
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

function isOpenApproval(interaction: Interaction): boolean {
  return interaction.status === "open" && interaction.request.kind === "approval";
}

/** Every approval ctx.ask in the transcript, oldest first, inline or attached to a tool call. */
function approvalsIn(messages: readonly EveMessage[]): Interaction[] {
  const found: Interaction[] = [];
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === "interaction" && part.request.kind === "approval") found.push(part);
      if (part.type === "tool" && part.interaction?.request.kind === "approval") found.push(part.interaction);
    }
  }
  return found;
}

/**
 * Hub coordinator chat plus the cross-boundary governance card. Streams the hub over `useEveAgent`,
 * renders replies through Streamdown with AI Elements, groups same-step A2A calls as one parallel
 * federation task, and routes `ctx.ask` approvals to the governance card below the chat.
 */
export function HubChat({
  initialSessionId,
  focusSignal,
  peerTools,
  onTurnSettled,
  onGovernanceChange,
}: {
  readonly initialSessionId?: string;
  readonly focusSignal: number;
  readonly peerTools: readonly string[];
  readonly onTurnSettled: () => void;
  readonly onGovernanceChange: (state: GovernanceState) => void;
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
    async (text: string, source: "composer" | "preset" = "composer") => {
      const message = text.trim();
      if (!message || resuming) return;
      setSendError(null);
      // Sending re-pins the conversation to the newest message, even if the reader scrolled up.
      void conversation.current?.scrollToBottom();
      track("hub_message_sent", { source });
      try {
        await agent.send(message);
      } catch (error) {
        setSendError(error instanceof Error ? error.message : String(error));
      }
    },
    [agent, resuming],
  );

  // Schematic and strip "Message hub" focuses the composer.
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
  const strayApprovals = strayInteractions.filter((i) => i.request.kind === "approval") as unknown as Interaction[];
  const strayOthers = strayInteractions.filter((i) => i.request.kind !== "approval");

  const approvals = [...approvalsIn(agent.messages), ...strayApprovals];
  const pendingApproval = approvals.find(isOpenApproval);
  const latestApproval = approvals.at(-1);
  const governance = governanceStateOf(pendingApproval, latestApproval);
  useEffect(() => onGovernanceChange(governance), [governance, onGovernanceChange]);

  const governedPreset = CHAT_PRESETS.find((p) => p.id === "governed")!;

  return (
    <>
      <Panel
        id="hub-chat"
        title="Hub coordinator"
        titleId="hub-chat-title"
        aside="/eve/hub/v1"
        className="min-h-[420px] scroll-mt-4"
        bodyClassName="flex flex-col"
      >
        <Conversation className="h-[390px] min-h-0 flex-none" contextRef={conversation}>
          <ConversationContent className="gap-0 px-3 py-1" scrollClassName="scroll-quiet">
            {agent.messages.length === 0 ? (
              <EmptyChat resuming={resuming} />
            ) : (
              agent.messages.map((message) => (
                <MessageView key={message.id} message={message} disabled={resuming} onRespond={respond} />
              ))
            )}
            {busy && turn && !strayInteractions.length ? (
              <p className="inline-flex items-center gap-2 py-2 pl-[30px] text-[12.5px] text-ink-3">
                <LoaderCircle className="size-3 animate-spin" />
                <Shimmer as="span" duration={1.6}>
                  hub is coordinating
                </Shimmer>
              </p>
            ) : null}
          </ConversationContent>
          <ConversationScrollButton />
        </Conversation>

        {strayOthers.length > 0 ? (
          <div className="scroll-quiet max-h-[45%] space-y-2 overflow-y-auto border-t border-warn p-3">
            {strayOthers.map((interaction) => (
              <ApprovalCard
                key={interaction.interactionId}
                interaction={interaction}
                disabled={resuming}
                onRespond={respond}
              />
            ))}
          </div>
        ) : null}

        <div role="group" aria-label="Quick prompts" className="grid min-w-0 grid-cols-1 gap-1 border-t border-line px-3 py-2">
          {CHAT_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              disabled={resuming}
              title={preset.prompt}
              onClick={() => void send(preset.prompt, "preset")}
              className="flex w-full min-w-0 flex-wrap cursor-pointer items-baseline justify-between gap-x-2 gap-y-0.5 rounded-md border border-line bg-deck px-2.5 py-1.5 text-left text-[13px] text-ink transition-colors hover:border-ink-3 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className="min-w-0 flex-1 truncate">{preset.label}</span>
              <small className="font-mono text-[11.5px] whitespace-nowrap text-ink-3">{preset.hint}</small>
            </button>
          ))}
        </div>

        <div className="px-3 pb-3">
          {agent.error || sendError ? (
            <p role="alert" className="mb-2 rounded-md border border-bad px-2.5 py-1.5 text-[12.5px] text-bad">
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
            className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-1.5"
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
              placeholder={resuming ? "Catching up on this session" : busy ? "Steer the running turn" : "Message the hub"}
              className="max-h-36 min-h-[34px] resize-none rounded-[7px] border-line-strong bg-deck py-1.5 text-[13.5px] placeholder:text-ink-3"
            />
            <div className="flex gap-1.5">
              {turn ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void agent.cancel()}
                  className="h-[34px] rounded-[7px]"
                >
                  <CircleStop /> Stop
                </Button>
              ) : null}
              <Button type="submit" disabled={resuming || draft.trim().length === 0} className="h-[34px] rounded-[7px]">
                <SendHorizontal /> Send
              </Button>
            </div>
          </form>
          <div className="mt-1.5 flex items-center gap-2 font-mono text-[12px] text-ink-3">
            <StatusDot status={agent.status} />
            <span>{agent.status}</span>
            {agent.session ? (
              <span className="truncate" title={agent.session.sessionId}>
                {agent.session.sessionId.slice(0, 14)}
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
              className="ml-auto inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-ink-2 transition-colors hover:bg-raise hover:text-ink"
            >
              <RotateCcw className="size-3" /> New session
            </button>
          </div>
        </div>
      </Panel>

      <GovernanceApproval
        pending={pendingApproval}
        latest={latestApproval}
        disabled={resuming}
        onRespond={respond}
        onRunGoverned={() => void send(governedPreset.prompt, "preset")}
      />
    </>
  );
}

function StatusDot({ status }: { readonly status: string }) {
  const color = status === "idle" ? "bg-ok" : status === "busy" ? "bg-p-a2a" : "bg-warn";
  return <span className={cn("size-[7px] rounded-full", color, status !== "idle" && "animate-pulse")} />;
}

function EmptyChat({ resuming }: { readonly resuming: boolean }) {
  if (resuming) {
    return (
      <p className="flex items-center gap-2 py-8 text-[13px] text-ink-3">
        <LoaderCircle className="size-3.5 animate-spin" /> Replaying the saved hub session
      </p>
    );
  }
  return (
    <div className="grid grid-cols-[22px_minmax(0,1fr)] gap-2 py-2">
      <span className="grid size-[22px] place-items-center rounded-md bg-raise text-ink-2">
        <Bot className="size-3.5" />
      </span>
      <div>
        <span className="text-[12px] font-semibold text-ink-3">hub</span>
        <p className="mt-px max-w-[65ch] text-[13.5px]">
          I coordinate this mesh. Ask for work and I fan it out to analyst and verifier over A2A, in parallel when I
          can. Anything that leaves the workspace waits for your approval first. Start with a quick prompt below.
        </p>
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
      <Message from="assistant" className="border-b border-line py-2 last:border-b-0">
        <MessageAvatar className="size-[22px] border-0 bg-raise text-ink-2">
          <User className="size-3.5" />
        </MessageAvatar>
        <MessageContent variant="flat" className={cn("gap-0.5", status === "submitted" && "opacity-70")}>
          <span className="text-[12px] font-semibold text-ink-3">You</span>
          <p className="max-w-[65ch] text-[13.5px] whitespace-pre-wrap">{text}</p>
          {status === "failed" ? <span className="text-[12px] text-bad">Failed to send</span> : null}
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
    <Message from="assistant" className="border-b border-line py-2 last:border-b-0">
      <MessageAvatar className="size-[22px] border-0 bg-raise text-ink-2">
        <Bot className="size-3.5" />
      </MessageAvatar>
      <MessageContent variant="flat" className="gap-1.5 text-[13.5px]">
        <span className="text-[12px] font-semibold text-ink-3">hub</span>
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
      return (
        <p className="inline-flex items-center gap-1.5 font-mono text-[12px] text-ink-2">
          <Paperclip className="size-3.5" /> {part.filename ?? part.mediaType}
        </p>
      );
    case "interaction":
      return isOpenApproval(part) ? (
        <ApprovalPointer interaction={part} />
      ) : (
        <ApprovalCard interaction={part} disabled={disabled} onRespond={onRespond} />
      );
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
            <pre className="font-mono text-[12px] whitespace-pre-wrap text-ink-2">{part.inputText}</pre>
          ) : (
            <>
              {part.input !== undefined ? <ToolInput input={part.input} /> : null}
              <ToolOutput output={part.output} errorText={part.error?.message} />
            </>
          )}
        </ToolContent>
      </Tool>
      {part.interaction ? (
        isOpenApproval(part.interaction) ? (
          <ApprovalPointer interaction={part.interaction} />
        ) : (
          <ApprovalCard interaction={part.interaction} disabled={disabled} onRespond={onRespond} />
        )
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
  const names = hops.map((h) => h.name.replace(/^a2a_/, ""));
  const peers = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");
  const settled = hops.every((h) => h.state !== "streaming" && h.state !== "requested" && h.state !== "running");
  return (
    <Task defaultOpen>
      <TaskTrigger
        title={`Parallel A2A federation: ${peers}`}
        icon={<Network className="size-3.5 text-p-a2a" />}
        meta={
          <span className="font-mono text-[12px] text-ink-3">
            {done} of {hops.length} done{settled ? "" : ", in flight"}
          </span>
        }
      />
      <TaskContent>
        {hops.map((hop) => (
          <TaskItem key={hop.callId} className="space-y-1.5">
            <div className="flex items-center gap-2">
              <span className="font-mono text-[12px] text-p-a2a">{hop.name}</span>
              {getStatusBadge(mapEveToolState(hop.state), hop.state)}
            </div>
            <ToolCall part={hop} disabled={disabled} onRespond={onRespond} />
          </TaskItem>
        ))}
      </TaskContent>
    </Task>
  );
}
