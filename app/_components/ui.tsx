"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

import { protocolMeta } from "./protocol-meta";

/** A lane's two ribbon colours as a 16×2 hairline, the only colour the chrome carries. */
export function Swatch({ protocol, className }: { readonly protocol: string | "all"; readonly className?: string }) {
  if (protocol === "all") return <i className={cn("sw all", className)} aria-hidden />;
  const meta = protocolMeta(protocol);
  return <i className={cn("sw", className)} style={{ "--a": meta.a, "--b": meta.b } as React.CSSProperties} aria-hidden />;
}

/** Copies through the Clipboard API, falling back to a hidden textarea where it is blocked. */
export async function copyText(value: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // fall through
    }
  }
  const area = document.createElement("textarea");
  area.value = value;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

/** A link-weight copy action: names what it copies, then says Copied. */
export function CopyButton({
  value,
  label = "Copy",
  className,
  onCopied,
}: {
  readonly value: string;
  readonly label?: string;
  readonly className?: string;
  /** Runs after a successful copy, e.g. to record an analytics event. */
  readonly onCopied?: () => void;
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = useCallback(async () => {
    const ok = await copyText(value);
    setState(ok ? "copied" : "failed");
    if (ok) onCopied?.();
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 1600);
  }, [value, onCopied]);

  return (
    <button type="button" onClick={() => void copy()} title={value} className={cn("linkbtn", className)}>
      <span aria-live="polite">{state === "copied" ? "Copied" : state === "failed" ? "Press Ctrl+C to copy" : label}</span>
    </button>
  );
}

export function JsonView({ value, maxHeight = "8.5rem", label }: { readonly value: unknown; readonly maxHeight?: string; readonly label?: string }) {
  return <CodeView code={safeStringify(value)} maxHeight={maxHeight} label={label ?? "Payload preview"} />;
}

export function CodeView({ code, maxHeight = "8.5rem", label }: { readonly code: string; readonly maxHeight?: string; readonly label: string }) {
  return (
    <pre tabIndex={0} aria-label={label} className="codeview" style={{ maxHeight }}>
      {code}
    </pre>
  );
}

export function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}
