"use client";

import type { ClientSessionState } from "eve/client";
import { activeTurn, openInteractions } from "eve/events";
import { useEveAgent, type EveMessage, type EveMessagePart, type EveToolPart, type Interaction } from "eve/react";
import { track } from "@vercel/analytics";
import { LoaderCircle, Network, Paperclip } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { StickToBottomContext } from "use-stick-to-bottom";

import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import { MessageResponse } from "@/components/ai-elements/message";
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

import { isApprovalRequest } from "../_lib/approval";
import { extractJsonRenderSpecs } from "../_lib/gen-ui";
import { ApprovalCard } from "./approval-card";
import { GenUiRenderer } from "./gen-ui-renderer";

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
  return interaction.status === "open" && isApprovalRequest(interaction.request);
}

/** Every approval ctx.ask in the transcript, oldest first, inline or attached to a tool call. */
function approvalsIn(messages: readonly EveMessage[]): Interaction[] {
  const found: Interaction[] = [];
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === "interaction" && isApprovalRequest(part.request)) found.push(part);
      if (part.type === "tool" && part.interaction && isApprovalRequest(part.interaction.request)) found.push(part.interaction);
    }
  }
  return found;
}

export type HubAnswer = { interactionId: string; optionId?: string; text?: string };
export type Respond = (answers: readonly HubAnswer[]) => Promise<unknown>;

/**
 * The hub session, lifted above the page so the mesh can show (and answer) a held ctx.ask while
 * the chat streams below it. Streams over `useEveAgent`; `respond` answers interactions.
 */
export function useHub({
  initialSessionId,
  peerTools,
  onTurnSettled,
}: {
  readonly initialSessionId?: string;
  readonly peerTools: readonly string[];
  readonly onTurnSettled: () => void;
}) {
  const [sendError, setSendError] = useState<string | null>(null);
  const conversation = useRef<StickToBottomContext>(null);
  const peerToolsRef = useRef(peerTools);
  const settledRef = useRef(onTurnSettled);
  useEffect(() => {
    peerToolsRef.current = peerTools;
    settledRef.current = onTurnSettled;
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
    onFinish: () => settledRef.current(),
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

  const respond = useCallback<Respond>((answers) => agent.respond([...answers]), [agent]);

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
  const strayApprovals = strayInteractions.filter((i) => isApprovalRequest(i.request)) as unknown as Interaction[];
  const strayOthers = strayInteractions.filter((i) => !isApprovalRequest(i.request)) as unknown as Interaction[];

  const approvals = [...approvalsIn(agent.messages), ...strayApprovals];
  const pendingApproval = approvals.find(isOpenApproval);
  const latestApproval = approvals.at(-1);

  return {
    agent,
    conversation,
    send,
    respond,
    resuming,
    busy: agent.status === "busy",
    sendError,
    setSendError,
    strayInteractions,
    strayOthers,
    pendingApproval,
    latestApproval,
  };
}

export type Hub = ReturnType<typeof useHub>;

/**
 * Hub coordinator chat. Renders replies through Streamdown with AI Elements and groups same-step
 * A2A calls as one parallel federation task. An approval ctx.ask is decided on the mesh, where the
 * hop is held; the transcript points there.
 */
export function HubChat({
  hub,
  focusSignal,
  onReviewHold,
}: {
  readonly hub: Hub;
  readonly focusSignal: number;
  readonly onReviewHold: () => void;
}) {
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const { agent, resuming, busy, send } = hub;
  const turn = activeTurn(agent.view);

  // "Ask the hub" focuses the composer.
  useEffect(() => {
    if (focusSignal > 0) input.current?.focus({ preventScroll: true });
  }, [focusSignal]);

  return (
    <div className="chat">
      <ReviewContext.Provider value={onReviewHold}>
        <Conversation className="chat-log" contextRef={hub.conversation}>
          <ConversationContent className="gap-0 px-0 py-0" scrollClassName="scroll-quiet">
            {agent.messages.length === 0 ? (
              <EmptyChat resuming={resuming} />
            ) : (
              agent.messages.map((message) => (
                <MessageView key={message.id} message={message} disabled={resuming} onRespond={hub.respond} />
              ))
            )}
            {busy && turn && !hub.strayInteractions.length ? (
              <p className="chat-working">
                <Shimmer as="span" duration={1.6}>
                  The hub is coordinating
                </Shimmer>
              </p>
            ) : null}
          </ConversationContent>
          <ConversationScrollButton />
        </Conversation>
      </ReviewContext.Provider>

      {hub.strayOthers.length > 0 ? (
        <div className="chat-tray">
          {hub.strayOthers.map((interaction) => (
            <ApprovalCard key={interaction.interactionId} interaction={interaction} disabled={resuming} onRespond={hub.respond} />
          ))}
        </div>
      ) : null}

      <ul className="presets" aria-label="Quick prompts">
        {CHAT_PRESETS.map((preset) => (
          <li key={preset.id}>
            <button
              type="button"
              disabled={resuming}
              title={preset.prompt}
              onClick={() => void send(preset.prompt, "preset")}
              className="preset"
            >
              <span>{preset.label}</span>
              <small>{preset.hint}</small>
            </button>
          </li>
        ))}
      </ul>

      {agent.error || hub.sendError ? (
        <p role="alert" className="chat-error">
          {hub.sendError ?? agent.error?.message}
        </p>
      ) : null}

      <form
        onSubmit={(event) => {
          event.preventDefault();
          const text = draft;
          setDraft("");
          void send(text);
        }}
        className="composer"
      >
        <textarea
          ref={input}
          id="hub-composer"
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
        />
        {turn ? (
          <button type="button" className="btn outline" onClick={() => void agent.cancel()}>
            Stop
          </button>
        ) : null}
        <button type="submit" className="btn primary" disabled={resuming || draft.trim().length === 0}>
          Send
          <Arrow />
        </button>
      </form>
      <p className="chat-foot">
        <span>
          {agent.status === "idle" ? "Idle" : agent.status === "busy" ? "Working" : agent.status === "resuming" ? "Resuming" : agent.status}
        </span>
        {agent.session ? (
          <code title={agent.session.sessionId}>{agent.session.sessionId.slice(0, 14)}</code>
        ) : null}
        <button
          type="button"
          className="linkbtn"
          onClick={() => {
            agent.newSession();
            setSessionParam(undefined);
            hub.setSendError(null);
            input.current?.focus();
          }}
        >
          New session
        </button>
      </p>
    </div>
  );
}

/** The chevron that grows a shaft on hover, as on every primary action. */
export function Arrow() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden className="arrow">
      <path className="shaft" d="M0 5h7" stroke="currentColor" strokeWidth="1.6" />
      <path className="head" d="M1 1l4 4-4 4" stroke="currentColor" strokeWidth="1.6" fill="none" />
    </svg>
  );
}

const ReviewContext = createContext<() => void>(() => {});

function EmptyChat({ resuming }: { readonly resuming: boolean }) {
  if (resuming) {
    return (
      <p className="chat-empty">
        <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> Replaying the saved hub session.
      </p>
    );
  }
  return (
    <div className="turn">
      <span className="who">hub</span>
      <p className="chat-intro">
        I coordinate this mesh. <span>Ask for work and I fan it out to analyst and verifier, in parallel when I can.
        Anything that leaves the workspace waits at the boundary for your approval.</span>
      </p>
    </div>
  );
}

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
      <div className="turn" data-pending={status === "submitted" ? "" : undefined}>
        <span className="who">You</span>
        <div className="min-w-0">
          <p className="said">{text}</p>
          {status === "failed" ? <p className="chat-error">Not sent. Try again.</p> : null}
        </div>
      </div>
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
    <div className="turn">
      <span className="who">hub</span>
      <div className="flex min-w-0 flex-col gap-2">{rendered}</div>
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
      // eve's task plumbing (eve__task_wait, eve__task_cancel) says nothing the transcript doesn't.
      return part.hidden || part.name.startsWith("eve__task_") ? null : (
        <ToolCall part={part} disabled={disabled} onRespond={onRespond} />
      );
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

/** Inline stand-in for an open approval: the decision itself sits on the mesh, at the held hop. */
function ApprovalPointer({ interaction }: { readonly interaction: Interaction }) {
  const review = useContext(ReviewContext);
  const title = interaction.request.title ?? interaction.request.prompt;
  return (
    <p className="pointer">
      <span>
        <b>Held at the boundary.</b> {title}
      </span>
      <button type="button" className="linkbtn" onClick={review}>
        Review on the mesh
      </button>
    </p>
  );
}
