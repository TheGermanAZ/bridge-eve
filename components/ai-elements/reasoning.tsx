"use client";

import { BrainIcon, ChevronDownIcon } from "lucide-react";
import { createContext, memo, useContext, useEffect, useRef, useState, type ComponentProps } from "react";
import { Streamdown } from "streamdown";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

import { Shimmer } from "./shimmer";
import { streamdownPlugins } from "./streamdown";

type ReasoningContextValue = {
  isStreaming: boolean;
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
  duration: number | undefined;
};

const ReasoningContext = createContext<ReasoningContextValue | null>(null);

export const useReasoning = () => {
  const context = useContext(ReasoningContext);
  if (!context) throw new Error("Reasoning components must be used within Reasoning");
  return context;
};

export type ReasoningProps = ComponentProps<typeof Collapsible> & {
  isStreaming?: boolean;
  duration?: number;
};

const AUTO_CLOSE_DELAY = 1000;
const MS_IN_S = 1000;

/** Opens while the model reasons, then folds itself away a second after it finishes. */
export const Reasoning = memo(
  ({
    className,
    isStreaming = false,
    open,
    defaultOpen = true,
    onOpenChange,
    duration: durationProp,
    children,
    ...props
  }: ReasoningProps) => {
    const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
    const isOpen = open ?? uncontrolledOpen;
    const setIsOpen = (next: boolean) => {
      setUncontrolledOpen(next);
      onOpenChange?.(next);
    };
    const [duration, setDuration] = useState<number | undefined>(durationProp);
    const [hasAutoClosed, setHasAutoClosed] = useState(false);
    const startTime = useRef<number | null>(null);

    useEffect(() => {
      if (isStreaming) {
        if (startTime.current === null) startTime.current = Date.now();
      } else if (startTime.current !== null) {
        setDuration(Math.ceil((Date.now() - startTime.current) / MS_IN_S));
        startTime.current = null;
      }
    }, [isStreaming]);

    useEffect(() => {
      if (defaultOpen && !isStreaming && isOpen && !hasAutoClosed && duration !== undefined) {
        const timer = setTimeout(() => {
          setUncontrolledOpen(false);
          onOpenChange?.(false);
          setHasAutoClosed(true);
        }, AUTO_CLOSE_DELAY);
        return () => clearTimeout(timer);
      }
    }, [isStreaming, isOpen, defaultOpen, hasAutoClosed, duration, onOpenChange]);

    return (
      <ReasoningContext.Provider value={{ isStreaming, isOpen, setIsOpen, duration }}>
        <Collapsible
          className={cn("not-prose rounded-lg border border-border/70 bg-canvas/60 px-2.5 py-1.5", className)}
          onOpenChange={setIsOpen}
          open={isOpen}
          {...props}
        >
          {children}
        </Collapsible>
      </ReasoningContext.Provider>
    );
  },
);
Reasoning.displayName = "Reasoning";

export type ReasoningTriggerProps = ComponentProps<typeof CollapsibleTrigger>;

const thinkingMessage = (isStreaming: boolean, duration?: number) => {
  if (isStreaming || duration === 0) return <Shimmer as="span" duration={1}>Thinking...</Shimmer>;
  if (duration === undefined) return <span>Reasoning</span>;
  return <span>Thought for {duration} second{duration === 1 ? "" : "s"}</span>;
};

export const ReasoningTrigger = memo(({ className, children, ...props }: ReasoningTriggerProps) => {
  const { isStreaming, isOpen, duration } = useReasoning();
  return (
    <CollapsibleTrigger
      className={cn(
        "flex w-full items-center gap-1.5 text-[11px] text-faint transition-colors hover:text-foreground",
        className,
      )}
      {...props}
    >
      {children ?? (
        <>
          <BrainIcon className="size-3" />
          {thinkingMessage(isStreaming, duration)}
          <ChevronDownIcon className={cn("ml-auto size-3 transition-transform", isOpen ? "rotate-180" : "rotate-0")} />
        </>
      )}
    </CollapsibleTrigger>
  );
});
ReasoningTrigger.displayName = "ReasoningTrigger";

export type ReasoningContentProps = ComponentProps<typeof CollapsibleContent> & { children: string };

export const ReasoningContent = memo(({ className, children, ...props }: ReasoningContentProps) => {
  const { isStreaming } = useReasoning();
  return (
    <CollapsibleContent
      className={cn(
        "mt-1.5 text-[12px] text-muted-foreground outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0",
        className,
      )}
      {...props}
    >
      <Streamdown plugins={streamdownPlugins} isAnimating={isStreaming}>
        {children}
      </Streamdown>
    </CollapsibleContent>
  );
});
ReasoningContent.displayName = "ReasoningContent";
