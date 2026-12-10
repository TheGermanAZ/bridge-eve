"use client";

import { Check, Copy } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";

import { protocolMeta } from "./protocol-meta";

/**
 * The lane's dash pattern at legend size. Matches the schematic trace classes in globals.css, so a
 * lane reads the same in the filter bar, the envelope table and on the wire.
 */
const SWATCH: Record<string, { dash?: string; width: number; cap?: "round" }> = {
  a2a: { width: 2.2, cap: "round" },
  mcp: { dash: "5 3", width: 2.2 },
  acp: { dash: "0.5 4", width: 2.6, cap: "round" },
  "remote-eve": { dash: "7 2.5 1.5 2.5", width: 2.2 },
  web: { dash: "10 3", width: 1.6 },
};

export function LaneSwatch({ protocol, className }: { readonly protocol: string | "all"; readonly className?: string }) {
  if (protocol === "all") {
    return (
      <svg viewBox="0 0 22 8" className={cn("sw", className)} aria-hidden>
        <path d="M1 2h20" stroke="var(--color-p-a2a)" strokeWidth={1.4} />
        <path d="M1 4h20" stroke="var(--color-p-mcp)" strokeWidth={1.4} strokeDasharray="4 2" />
        <path d="M1 6h20" stroke="var(--color-p-remote)" strokeWidth={1.4} />
      </svg>
    );
  }
  const s = SWATCH[protocol] ?? { width: 2 };
  return (
    <svg viewBox="0 0 22 8" className={cn("sw", className)} aria-hidden>
      <path
        d="M2 4h18"
        stroke={protocolMeta(protocol).color}
        strokeWidth={s.width}
        strokeDasharray={s.dash}
        strokeLinecap={s.cap}
      />
    </svg>
  );
}

/** Lane badge: swatch plus the protocol name, colored by lane. */
export function ProtocolBadge({ protocol, className }: { readonly protocol: string; readonly className?: string }) {
  const meta = protocolMeta(protocol);
  return (
    <span
      title={meta.description}
      className={cn("inline-flex shrink-0 items-center gap-1.5 font-mono text-[11.5px] font-semibold whitespace-nowrap", className)}
      style={{ color: meta.color }}
    >
      <LaneSwatch protocol={protocol} className="w-[18px]" />
      {meta.label}
    </span>
  );
}

const STATUS_TONE: Record<string, { color: string; label: string }> = {
  online: { color: "var(--color-ok)", label: "online" },
  "local-built-in": { color: "var(--color-p-a2a)", label: "built-in" },
  unreachable: { color: "var(--color-bad)", label: "unreachable" },
  ok: { color: "var(--color-ok)", label: "ok" },
  awaiting_approval: { color: "var(--color-warn)", label: "held at ctx.ask" },
  error: { color: "var(--color-bad)", label: "error" },
};

export function StatusBadge({ status }: { readonly status: string }) {
  const tone = STATUS_TONE[status] ?? { color: "var(--color-muted-foreground)", label: status };
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-[12px] text-ink-2">
      <span className="size-[7px] rounded-full" style={{ background: tone.color }} />
      {tone.label}
    </span>
  );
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

export const studioButton =
  "inline-flex min-h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-[7px] border border-line-strong bg-panel px-3 py-1 text-[13px] font-medium whitespace-nowrap text-ink transition-colors hover:border-ink-3 disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:size-3.5 [&_svg]:shrink-0";
export const studioButtonSm = "min-h-7 px-2.5 py-0.5 text-[12.5px]";

export function CopyButton({
  value,
  label = "Copy",
  className = "",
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

  const text = state === "copied" ? "Copied" : state === "failed" ? "Press Ctrl+C to copy" : label;
  return (
    <button
      type="button"
      onClick={() => void copy()}
      aria-label={label ? undefined : state === "copied" ? "Copied" : "Copy"}
      title={value}
      className={cn(studioButton, studioButtonSm, state === "copied" && "text-ok", className)}
    >
      {state === "copied" ? <Check /> : <Copy />}
      {label ? <span aria-live="polite">{text}</span> : null}
    </button>
  );
}

export function JsonView({ value, maxHeight = "8.5rem", label }: { readonly value: unknown; readonly maxHeight?: string; readonly label?: string }) {
  return <CodeView code={safeStringify(value)} maxHeight={maxHeight} label={label ?? "Payload preview"} />;
}

export function CodeView({ code, maxHeight = "8.5rem", label }: { readonly code: string; readonly maxHeight?: string; readonly label: string }) {
  return (
    <pre
      tabIndex={0}
      aria-label={label}
      className="scroll-quiet overflow-auto rounded-md border border-line bg-deck px-2.5 py-2 font-mono text-[12px] leading-normal whitespace-pre text-ink-2"
      style={{ maxHeight }}
    >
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

export function Panel({
  title,
  titleId,
  aside,
  actions,
  children,
  className = "",
  bodyClassName = "",
  id,
}: {
  readonly title: ReactNode;
  readonly titleId?: string;
  readonly aside?: ReactNode;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
  readonly bodyClassName?: string;
  readonly id?: string;
}) {
  return (
    <section
      id={id}
      aria-labelledby={titleId}
      className={cn("flex min-h-0 min-w-0 flex-col rounded-lg border border-line-strong bg-panel shadow-panel", className)}
    >
      <header className="flex min-h-10 shrink-0 items-center gap-2 border-b border-line px-3 py-2">
        <h2 id={titleId} className="text-[14px] font-semibold text-ink">
          {title}
        </h2>
        {aside ? <span className="ml-auto truncate font-mono text-[12px] text-ink-3">{aside}</span> : null}
        {actions ? <div className={cn("flex items-center gap-1.5", !aside && "ml-auto")}>{actions}</div> : null}
      </header>
      <div className={cn("relative min-h-0 min-w-0 flex-1", bodyClassName)}>{children}</div>
    </section>
  );
}

export function IconButton({
  label,
  onClick,
  children,
  disabled,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
  readonly disabled?: boolean;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className="inline-flex size-8 cursor-pointer items-center justify-center rounded-[7px] border border-line-strong bg-panel text-ink-2 transition-colors hover:border-ink-3 hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
    >
      {children}
    </button>
  );
}
