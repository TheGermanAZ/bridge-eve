"use client";

import { Check, Copy } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { protocolMeta } from "./protocol-meta";

export function ProtocolBadge({ protocol, size = "sm" }: { readonly protocol: string; readonly size?: "sm" | "xs" }) {
  const meta = protocolMeta(protocol);
  return (
    <span
      title={meta.description}
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border font-mono uppercase tracking-wide ${
        size === "xs" ? "px-1.5 py-px text-[9.5px]" : "px-2 py-0.5 text-[10.5px]"
      }`}
      style={{
        color: meta.color,
        borderColor: `color-mix(in oklab, ${meta.color} 32%, transparent)`,
        background: `color-mix(in oklab, ${meta.color} 9%, transparent)`,
      }}
    >
      <span className="size-1.5 rounded-full" style={{ background: meta.color }} />
      {meta.label}
    </span>
  );
}

const STATUS_TONE: Record<string, { color: string; label: string }> = {
  online: { color: "var(--color-ok)", label: "online" },
  "local-built-in": { color: "var(--color-p-a2a)", label: "built-in" },
  unreachable: { color: "var(--color-bad)", label: "unreachable" },
  ok: { color: "var(--color-ok)", label: "ok" },
  awaiting_approval: { color: "var(--color-warn)", label: "awaiting approval" },
  error: { color: "var(--color-bad)", label: "error" },
};

export function StatusBadge({ status }: { readonly status: string }) {
  const tone = STATUS_TONE[status] ?? { color: "var(--color-muted-foreground)", label: status };
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-line bg-raised px-1.5 py-0.5 text-[11px] text-muted-foreground">
      <span className="relative flex size-1.5">
        {status === "online" || status === "awaiting_approval" ? (
          <span
            className="absolute inset-0 animate-pulse-ring rounded-full"
            style={{ background: tone.color }}
          />
        ) : null}
        <span className="relative size-1.5 rounded-full" style={{ background: tone.color }} />
      </span>
      {tone.label}
    </span>
  );
}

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
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      // Clipboard API can be blocked (insecure origin, iframe); fall back to a hidden textarea.
      const area = document.createElement("textarea");
      area.value = value;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.append(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    setCopied(true);
    onCopied?.();
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1400);
  }, [value, onCopied]);

  return (
    <button
      type="button"
      onClick={() => void copy()}
      aria-label={copied ? "Copied" : label || "Copy"}
      title={label || "Copy"}
      className={`inline-flex items-center gap-1.5 rounded-md border border-line bg-raised px-2 py-1 text-[11px] text-muted-foreground transition hover:border-line-strong hover:text-ink focus-visible:ring-2 focus-visible:ring-p-a2a/50 focus-visible:outline-none ${className}`}
    >
      {copied ? <Check className="size-3 text-ok" /> : <Copy className="size-3" />}
      {label ? (copied ? "Copied" : label) : null}
    </button>
  );
}

export function JsonView({ value, maxHeight = "18rem" }: { readonly value: unknown; readonly maxHeight?: string }) {
  const text = safeStringify(value);
  return (
    <div className="relative">
      <pre
        className="scroll-quiet overflow-auto rounded-lg border border-line bg-canvas p-3 font-mono text-[11.5px] leading-relaxed text-muted-foreground"
        style={{ maxHeight }}
      >
        <code>{text}</code>
      </pre>
      <CopyButton value={text} label="Copy JSON" className="absolute top-2 right-2" />
    </div>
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
  icon,
  actions,
  children,
  className = "",
  bodyClassName = "",
}: {
  readonly title: ReactNode;
  readonly icon?: ReactNode;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
  readonly bodyClassName?: string;
}) {
  return (
    <section
      className={`flex min-h-0 flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-[0_1px_0_0_rgba(255,255,255,0.03)_inset] ${className}`}
    >
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-4">
        {icon ? <span className="text-muted-foreground">{icon}</span> : null}
        <h2 className="text-[13px] font-medium tracking-tight text-ink">{title}</h2>
        <div className="ml-auto flex items-center gap-1.5">{actions}</div>
      </header>
      <div className={`relative min-h-0 flex-1 ${bodyClassName}`}>{children}</div>
    </section>
  );
}

export function IconButton({
  label,
  onClick,
  children,
  disabled,
  tone = "default",
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
  readonly disabled?: boolean;
  readonly tone?: "default" | "danger" | "active";
}) {
  const toneClass =
    tone === "danger"
      ? "hover:border-bad/40 hover:text-bad"
      : tone === "active"
        ? "border-line-strong text-ink"
        : "hover:border-line-strong hover:text-ink";
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex size-7 items-center justify-center rounded-md border border-line bg-raised text-muted-foreground transition focus-visible:ring-2 focus-visible:ring-p-a2a/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40 ${toneClass}`}
    >
      {children}
    </button>
  );
}
