"use client";

import { CheckIcon, CopyIcon } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, type ComponentProps, type HTMLAttributes } from "react";
import { Streamdown } from "streamdown";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { streamdownPlugins } from "./streamdown";

type CodeBlockContextValue = { code: string };
const CodeBlockContext = createContext<CodeBlockContextValue>({ code: "" });

/** A fence longer than any backtick run inside the code, so the snippet can't close it early. */
function fenced(code: string, language: string): string {
  const longest = Math.max(0, ...Array.from(code.matchAll(/`+/g), (m) => m[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${language}\n${code}\n${fence}`;
}

export type CodeBlockProps = HTMLAttributes<HTMLDivElement> & {
  code: string;
  language: string;
};

/**
 * A highlighted snippet. Highlighting goes through Streamdown's Shiki plugin (the same one chat
 * replies use) in static mode; `children` render as header actions, such as a copy button.
 */
export const CodeBlock = ({ code, language, className, children, ...props }: CodeBlockProps) => (
  <CodeBlockContext.Provider value={{ code }}>
    <div
      className={cn("group/code relative w-full overflow-hidden rounded-lg border border-border bg-canvas", className)}
      {...props}
    >
      <Streamdown
        mode="static"
        controls={false}
        plugins={streamdownPlugins}
        className="text-[11.5px] [&_pre]:!m-0 [&_pre]:!rounded-none [&_pre]:!border-0 [&_pre]:!bg-transparent [&>*]:!my-0"
      >
        {fenced(code, language)}
      </Streamdown>
      {children ? <div className="absolute top-1.5 right-1.5 flex items-center gap-1">{children}</div> : null}
    </div>
  </CodeBlockContext.Provider>
);

export type CodeBlockCopyButtonProps = ComponentProps<typeof Button> & {
  onCopy?: () => void;
  onError?: (error: Error) => void;
  timeout?: number;
};

export const CodeBlockCopyButton = ({
  onCopy,
  onError,
  timeout = 1400,
  children,
  className,
  ...props
}: CodeBlockCopyButtonProps) => {
  const [isCopied, setIsCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const { code } = useContext(CodeBlockContext);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copyToClipboard = async () => {
    if (typeof window === "undefined" || !navigator?.clipboard?.writeText) {
      onError?.(new Error("Clipboard API not available"));
      return;
    }
    try {
      await navigator.clipboard.writeText(code);
      setIsCopied(true);
      onCopy?.();
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setIsCopied(false), timeout);
    } catch (error) {
      onError?.(error instanceof Error ? error : new Error(String(error)));
    }
  };

  const Icon = isCopied ? CheckIcon : CopyIcon;
  return (
    <Button
      aria-label={isCopied ? "Copied" : "Copy code"}
      className={cn("shrink-0 bg-raised/90 backdrop-blur", className)}
      onClick={() => void copyToClipboard()}
      size="sm"
      type="button"
      variant="secondary"
      {...props}
    >
      {children ?? <Icon className={cn("size-3", isCopied && "text-ok")} />}
    </Button>
  );
};
