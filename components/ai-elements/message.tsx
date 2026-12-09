"use client";

import { cva, type VariantProps } from "class-variance-authority";
import { memo, type ComponentProps, type HTMLAttributes } from "react";
import { Streamdown } from "streamdown";

import { cn } from "@/lib/utils";

import { streamdownPlugins } from "./streamdown";

export type MessageProps = HTMLAttributes<HTMLDivElement> & {
  from: "user" | "assistant" | "system";
};

export const Message = ({ className, from, ...props }: MessageProps) => (
  <div
    className={cn(
      "group flex w-full gap-2.5",
      from === "user" ? "is-user justify-end" : "is-assistant",
      className,
    )}
    data-role={from}
    {...props}
  />
);

const messageContentVariants = cva("flex min-w-0 flex-col gap-2 overflow-hidden text-[13px] leading-relaxed", {
  variants: {
    variant: {
      contained: [
        "max-w-[85%] rounded-2xl px-3.5 py-2",
        "group-[.is-user]:rounded-br-md group-[.is-user]:bg-raised group-[.is-user]:text-foreground group-[.is-user]:ring-1 group-[.is-user]:ring-line",
        "group-[.is-assistant]:flex-1 group-[.is-assistant]:text-foreground",
      ],
      flat: ["group-[.is-user]:max-w-[85%] group-[.is-user]:rounded-2xl group-[.is-user]:bg-raised group-[.is-user]:px-3.5 group-[.is-user]:py-2", "group-[.is-assistant]:flex-1"],
    },
  },
  defaultVariants: { variant: "contained" },
});

export type MessageContentProps = HTMLAttributes<HTMLDivElement> & VariantProps<typeof messageContentVariants>;

export const MessageContent = ({ children, className, variant, ...props }: MessageContentProps) => (
  <div className={cn(messageContentVariants({ variant, className }))} {...props}>
    {children}
  </div>
);

export type MessageAvatarProps = HTMLAttributes<HTMLSpanElement>;

export const MessageAvatar = ({ className, ...props }: MessageAvatarProps) => (
  <span
    className={cn(
      "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-raised text-p-a2a",
      className,
    )}
    {...props}
  />
);

export type MessageResponseProps = ComponentProps<typeof Streamdown>;

/** Markdown for a reply, streamed through Streamdown with Shiki code and Mermaid diagrams. */
export const MessageResponse = memo(
  ({ className, ...props }: MessageResponseProps) => (
    <Streamdown
      className={cn("size-full text-[13px] [&>*:first-child]:mt-0 [&>*:last-child]:mb-0", className)}
      plugins={streamdownPlugins}
      {...props}
    />
  ),
  (prev, next) => prev.children === next.children && prev.isAnimating === next.isAnimating,
);
MessageResponse.displayName = "MessageResponse";
