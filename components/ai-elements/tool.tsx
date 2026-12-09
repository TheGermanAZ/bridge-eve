"use client";

import {
  CheckCircleIcon,
  ChevronDownIcon,
  CircleIcon,
  ClockIcon,
  LoaderCircleIcon,
  ShieldAlertIcon,
  WrenchIcon,
  XCircleIcon,
} from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

import { CodeBlock } from "./code-block";
import type { AiToolState } from "./tool-state";

export { mapEveToolState, type AiToolState, type EveToolState } from "./tool-state";

export type ToolProps = ComponentProps<typeof Collapsible>;

export const Tool = ({ className, ...props }: ToolProps) => (
  <Collapsible
    className={cn("not-prose w-full overflow-hidden rounded-lg border border-border bg-canvas/70", className)}
    {...props}
  />
);

const STATUS: Record<AiToolState, { label: string; icon: ReactNode; tone: string }> = {
  "input-streaming": { label: "Pending", icon: <CircleIcon className="size-3" />, tone: "text-muted-foreground" },
  "input-available": {
    label: "Running",
    icon: <LoaderCircleIcon className="size-3 animate-spin" />,
    tone: "text-p-a2a",
  },
  "approval-requested": {
    label: "Awaiting approval",
    icon: <ShieldAlertIcon className="size-3" />,
    tone: "text-warn",
  },
  "approval-responded": { label: "Responded", icon: <CheckCircleIcon className="size-3" />, tone: "text-p-a2a" },
  "output-available": { label: "Completed", icon: <CheckCircleIcon className="size-3" />, tone: "text-ok" },
  "output-error": { label: "Error", icon: <XCircleIcon className="size-3" />, tone: "text-bad" },
  "output-denied": { label: "Denied", icon: <ClockIcon className="size-3" />, tone: "text-bad" },
};

export const getStatusBadge = (state: AiToolState, detail?: string) => {
  const status = STATUS[state];
  return (
    <Badge className={cn("gap-1 font-mono text-[10px]", status.tone)} variant="secondary">
      {status.icon}
      {detail ?? status.label}
    </Badge>
  );
};

export type ToolHeaderProps = Omit<ComponentProps<typeof CollapsibleTrigger>, "type" | "title"> & {
  title?: string;
  type: `tool-${string}`;
  state: AiToolState;
  /** Extra text after the title, such as eve's own label for the call. */
  subtitle?: string;
  /** Overrides the badge text (e.g. eve's raw call state). */
  stateLabel?: string;
  titleClassName?: string;
};

export const ToolHeader = ({
  className,
  title,
  type,
  state,
  subtitle,
  stateLabel,
  titleClassName,
  ...props
}: ToolHeaderProps) => (
  <CollapsibleTrigger
    className={cn("group flex w-full items-center gap-2 px-2.5 py-1.5 text-left hover:bg-raised/50", className)}
    {...props}
  >
    <WrenchIcon className={cn("size-3 shrink-0", STATUS[state].tone)} />
    <span className={cn("font-mono text-[11.5px] text-foreground", titleClassName)}>
      {title ?? type.split("-").slice(1).join("-")}
    </span>
    {subtitle ? <span className="truncate text-[11.5px] text-faint">{subtitle}</span> : null}
    <span className="ml-auto">{getStatusBadge(state, stateLabel)}</span>
    <ChevronDownIcon className="size-3 shrink-0 text-faint transition-transform group-data-[state=open]:rotate-180" />
  </CollapsibleTrigger>
);

export type ToolContentProps = ComponentProps<typeof CollapsibleContent>;

export const ToolContent = ({ className, ...props }: ToolContentProps) => (
  <CollapsibleContent
    className={cn(
      "space-y-2 border-t border-border p-2.5 text-popover-foreground outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0",
      className,
    )}
    {...props}
  />
);

function stringify(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

export type ToolInputProps = ComponentProps<"div"> & { input: unknown };

export const ToolInput = ({ className, input, ...props }: ToolInputProps) => (
  <div className={cn("space-y-1 overflow-hidden", className)} {...props}>
    <h4 className="text-[10px] tracking-wider text-faint uppercase">Parameters</h4>
    <CodeBlock code={stringify(input)} language="json" className="max-h-40 overflow-auto" />
  </div>
);

export type ToolOutputProps = ComponentProps<"div"> & {
  output: unknown;
  errorText?: string;
};

export const ToolOutput = ({ className, output, errorText, ...props }: ToolOutputProps) => {
  if (output === undefined && !errorText) return null;
  return (
    <div className={cn("space-y-1", className)} {...props}>
      <h4 className="text-[10px] tracking-wider text-faint uppercase">{errorText ? "Error" : "Result"}</h4>
      {errorText ? (
        <p className="rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-[11.5px] text-destructive">
          {errorText}
        </p>
      ) : null}
      {output !== undefined ? (
        <CodeBlock code={stringify(output)} language="json" className="max-h-56 overflow-auto" />
      ) : null}
    </div>
  );
};
