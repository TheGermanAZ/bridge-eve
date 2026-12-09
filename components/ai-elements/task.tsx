"use client";

import { ChevronDownIcon, SearchIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

export type TaskItemFileProps = ComponentProps<"div">;

export const TaskItemFile = ({ children, className, ...props }: TaskItemFileProps) => (
  <div
    className={cn(
      "inline-flex items-center gap-1 rounded-md border border-border bg-secondary px-1.5 py-0.5 font-mono text-[10.5px] text-foreground",
      className,
    )}
    {...props}
  >
    {children}
  </div>
);

export type TaskItemProps = ComponentProps<"div">;

export const TaskItem = ({ children, className, ...props }: TaskItemProps) => (
  <div className={cn("text-[12px] text-muted-foreground", className)} {...props}>
    {children}
  </div>
);

export type TaskProps = ComponentProps<typeof Collapsible>;

export const Task = ({ defaultOpen = true, className, ...props }: TaskProps) => (
  <Collapsible className={cn("rounded-lg border border-p-a2a/25 bg-p-a2a/[0.03] px-2.5 py-2", className)} defaultOpen={defaultOpen} {...props} />
);

export type TaskTriggerProps = ComponentProps<typeof CollapsibleTrigger> & {
  title: string;
  icon?: ReactNode;
  meta?: ReactNode;
};

export const TaskTrigger = ({ children, className, title, icon, meta, ...props }: TaskTriggerProps) => (
  <CollapsibleTrigger asChild className={cn("group", className)} {...props}>
    {children ?? (
      <button
        type="button"
        className="flex w-full cursor-pointer items-center gap-2 text-left text-[12px] text-muted-foreground transition-colors hover:text-foreground"
      >
        {icon ?? <SearchIcon className="size-3.5" />}
        <span className="font-medium">{title}</span>
        {meta ? <span className="ml-auto">{meta}</span> : null}
        <ChevronDownIcon className={cn("size-3.5 transition-transform group-data-[state=open]:rotate-180", meta ? "" : "ml-auto")} />
      </button>
    )}
  </CollapsibleTrigger>
);

export type TaskContentProps = ComponentProps<typeof CollapsibleContent>;

export const TaskContent = ({ children, className, ...props }: TaskContentProps) => (
  <CollapsibleContent
    className={cn(
      "text-popover-foreground outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0",
      className,
    )}
    {...props}
  >
    <div className="mt-2 space-y-2 border-l-2 border-p-a2a/30 pl-3">{children}</div>
  </CollapsibleContent>
);
