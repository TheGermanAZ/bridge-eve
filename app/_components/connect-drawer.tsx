"use client";

import { Braces, Network, SquareTerminal, X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

import { BRIDGE_ROUTES } from "@/lib/contracts";

import { CopyButton, ProtocolBadge } from "./ui";

export type ConnectTab = "acp" | "mcp" | "a2a";

interface Snippet {
  readonly title: string;
  readonly hint: string;
  readonly code: string;
}

function snippetsFor(tab: ConnectTab, origin: string): readonly Snippet[] {
  const hubBase = `${origin}/eve/hub`;
  const mcpUrl = `${origin}${BRIDGE_ROUTES.hubMcp}`;
  const a2aUrl = `${origin}${BRIDGE_ROUTES.hubA2A}`;
  const cardUrl = `${origin}/.well-known/agent-card.json`;

  switch (tab) {
    case "acp":
      return [
        {
          title: "Zed · Agent Settings → External Agents",
          hint: "Zed launches `eve acp` as a stdio subprocess and bridges ACP onto the hub's HTTP API. Open the bridge-eve root as the Zed workspace.",
          code: JSON.stringify(
            {
              agent_servers: {
                "bridge-eve-hub": {
                  type: "custom",
                  command: "pnpm",
                  args: ["exec", "eve", "acp", "--url", hubBase],
                  env: {},
                },
              },
            },
            null,
            2,
          ),
        },
        {
          title: "Headless smoke test",
          hint: "acpx starts the ACP process itself, so don't run `eve acp` separately.",
          code: `npx acpx@latest --agent 'pnpm exec eve acp --url ${hubBase}' exec 'Discover registered A2A capabilities'`,
        },
      ];
    case "mcp":
      return [
        {
          title: "Claude Code",
          hint: "The hub publishes agent_start / agent_get / agent_update / agent_cancel over Streamable HTTP.",
          code: `claude mcp add --transport http bridge-eve-hub ${mcpUrl}`,
        },
        {
          title: "Cursor · .cursor/mcp.json",
          hint: "Any Streamable HTTP MCP client works the same way.",
          code: JSON.stringify({ mcpServers: { "bridge-eve-hub": { url: mcpUrl } } }, null, 2),
        },
      ];
    case "a2a":
      return [
        {
          title: "Agent Card discovery",
          hint: "A2A clients discover the hub's skills and JSON-RPC endpoint from its public card.",
          code: `curl -s ${cardUrl} | jq '{name, url, skills: [.skills[].id]}'`,
        },
        {
          title: "A2A v1.0 SendMessage",
          hint: "Requests must carry `a2a-version: 1.0`. The hub forwards the verified OIDC principal on every downstream hop.",
          code: `curl ${a2aUrl} \\
  -H "content-type: application/json" \\
  -H "a2a-version: 1.0" \\
  -H "authorization: Bearer $VERCEL_OIDC_TOKEN" \\
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "SendMessage",
    "params": {
      "message": {
        "messageId": "'"$(uuidgen)"'",
        "role": "ROLE_USER",
        "parts": [{ "text": "Discover registered A2A capabilities" }]
      }
    }
  }'`,
        },
        {
          title: "@a2a-js/sdk",
          hint: "The official SDK resolves the card from the origin.",
          code: `import { ClientFactory } from "@a2a-js/sdk/client";

const client = await new ClientFactory().createFromUrl("${origin}");`,
        },
      ];
  }
}

const TABS: readonly { id: ConnectTab; label: string; icon: ReactNode; endpoint: string }[] = [
  { id: "acp", label: "Zed · ACP", icon: <SquareTerminal className="size-3.5" />, endpoint: "eve acp (stdio)" },
  { id: "mcp", label: "Claude Code / Cursor · MCP", icon: <Braces className="size-3.5" />, endpoint: BRIDGE_ROUTES.hubMcp },
  { id: "a2a", label: "A2A Agent Card", icon: <Network className="size-3.5" />, endpoint: BRIDGE_ROUTES.hubA2A },
];

export function ConnectDrawer({
  open,
  tab,
  origin,
  onTab,
  onClose,
}: {
  readonly open: boolean;
  readonly tab: ConnectTab;
  readonly origin: string;
  readonly onTab: (tab: ConnectTab) => void;
  readonly onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);

  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement;
    panel.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (opener.current instanceof HTMLElement) opener.current.focus();
    };
  }, [open, onClose]);

  if (!open) return null;
  const active = TABS.find((t) => t.id === tab)!;
  const snippets = snippetsFor(tab, origin);

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <button
        type="button"
        aria-label="Close connect drawer"
        onClick={onClose}
        className="absolute inset-0 animate-fade-in bg-black/60 backdrop-blur-[2px]"
      />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="connect-title"
        tabIndex={-1}
        className="relative flex h-full w-full max-w-[560px] animate-slide-in flex-col border-l border-line-strong bg-surface shadow-2xl outline-none"
      >
        <header className="flex items-start gap-3 border-b border-line px-5 py-4">
          <div>
            <h2 id="connect-title" className="text-[15px] font-semibold tracking-tight">
              Connect a client to the hub
            </h2>
            <p className="mt-0.5 text-[12px] text-muted">
              Same coordinator, three front doors. Every call shows up in the envelope stream.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="ml-auto rounded-md p-1.5 text-faint transition hover:bg-raised hover:text-ink"
          >
            <X className="size-4" />
          </button>
        </header>

        <nav className="flex gap-1 border-b border-line px-3 py-2" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => onTab(t.id)}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px] transition ${
                tab === t.id ? "bg-raised text-ink ring-1 ring-line-strong" : "text-muted hover:text-ink"
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
        </nav>

        <div className="scroll-quiet min-h-0 flex-1 space-y-5 overflow-y-auto p-5" role="tabpanel">
          <div className="flex items-center gap-2 rounded-lg border border-line bg-canvas px-3 py-2">
            <ProtocolBadge protocol={tab} />
            <code className="truncate font-mono text-[12px] text-muted">{active.endpoint}</code>
            {active.endpoint.startsWith("/") ? (
              <CopyButton value={`${origin}${active.endpoint}`} label="Copy URL" className="ml-auto" />
            ) : null}
          </div>
          {snippets.map((snippet) => (
            <section key={snippet.title}>
              <div className="mb-1.5 flex items-end gap-2">
                <div className="min-w-0">
                  <h3 className="text-[12.5px] font-medium text-ink">{snippet.title}</h3>
                  <p className="text-[11.5px] leading-relaxed text-faint">{snippet.hint}</p>
                </div>
                <CopyButton value={snippet.code} className="ml-auto shrink-0" />
              </div>
              <pre className="scroll-quiet overflow-x-auto rounded-lg border border-line bg-canvas p-3 font-mono text-[11.5px] leading-relaxed text-ink/90">
                <code>{snippet.code}</code>
              </pre>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
