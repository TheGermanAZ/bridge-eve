"use client";

import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerDescription, DrawerTitle } from "@ui-sdk/react/drawer";
import { Tabs, TabsIndicator, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { track } from "@vercel/analytics";
import { Braces, Network, PanelRight, SquareTerminal, X } from "lucide-react";
import type { ReactNode } from "react";

import { CodeBlock, CodeBlockCopyButton } from "@/components/ai-elements/code-block";
import { BRIDGE_ROUTES } from "@/lib/contracts";
import { cn } from "@/lib/utils";

import { CodeView, CopyButton, LaneSwatch, ProtocolBadge, studioButton, studioButtonSm } from "./ui";

export type ConnectTab = "acp" | "mcp" | "a2a";

interface Snippet {
  readonly title: string;
  readonly hint: string;
  readonly code: string;
  readonly language: string;
}

export function snippetsFor(tab: ConnectTab, origin: string): readonly Snippet[] {
  const hubBase = `${origin}/eve/hub`;
  const mcpUrl = `${origin}${BRIDGE_ROUTES.hubMcp}`;
  const a2aUrl = `${origin}${BRIDGE_ROUTES.hubA2A}`;
  const cardUrl = `${origin}/.well-known/agent-card.json`;

  switch (tab) {
    case "acp":
      return [
        {
          title: "Zed agent settings, external agents",
          hint: "Zed launches `eve acp` as a stdio subprocess and bridges ACP onto the hub's HTTP API. Open the bridge-eve root as the Zed workspace.",
          language: "json",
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
          language: "bash",
          code: `npx acpx@latest --agent 'pnpm exec eve acp --url ${hubBase}' exec 'Discover registered A2A capabilities'`,
        },
      ];
    case "mcp":
      return [
        {
          title: "Claude Code",
          hint: "The hub publishes agent_start, agent_get, agent_update and agent_cancel over Streamable HTTP.",
          language: "bash",
          code: `claude mcp add --transport http bridge-eve-hub ${mcpUrl}`,
        },
        {
          title: "Cursor, .cursor/mcp.json",
          hint: "Any Streamable HTTP MCP client works the same way.",
          language: "json",
          code: JSON.stringify({ mcpServers: { "bridge-eve-hub": { url: mcpUrl } } }, null, 2),
        },
      ];
    case "a2a":
      return [
        {
          title: "Agent Card discovery",
          hint: "A2A clients discover the hub's skills and JSON-RPC endpoint from its public card.",
          language: "bash",
          code: `curl -s ${cardUrl} | jq '{name, url, skills: [.skills[].id]}'`,
        },
        {
          title: "A2A v1.0 SendMessage",
          hint: "Requests must carry `a2a-version: 1.0`. The hub forwards the verified OIDC principal on every downstream hop.",
          language: "bash",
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
          language: "ts",
          code: `import { ClientFactory } from "@a2a-js/sdk/client";

const client = await new ClientFactory().createFromUrl("${origin}");`,
        },
      ];
  }
}

const TABS: readonly { id: ConnectTab; label: string; icon: ReactNode; endpoint: string }[] = [
  { id: "acp", label: "Zed ACP", icon: <SquareTerminal className="size-3.5" />, endpoint: "eve acp (stdio)" },
  { id: "mcp", label: "Claude Code and Cursor MCP", icon: <Braces className="size-3.5" />, endpoint: BRIDGE_ROUTES.hubMcp },
  { id: "a2a", label: "A2A Agent Card", icon: <Network className="size-3.5" />, endpoint: BRIDGE_ROUTES.hubA2A },
];

export function isConnectTab(value: string | null): value is ConnectTab {
  return value === "acp" || value === "mcp" || value === "a2a";
}

/**
 * Right-hand sheet with copy-ready client config for the hub's three front doors. The ui-sdk
 * Drawer owns focus trapping, Escape, outside presses and swipe-to-dismiss; Tabs owns arrow keys.
 */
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
  const copied = (protocol: ConnectTab, snippet: string) =>
    track("protocol_connect_copied", { protocol, snippet });

  return (
    <Drawer
      side="right"
      open={open}
      onOpenChange={(next) => {
        // The page's agent bridge can open the drawer too; keep the studio's state in step.
        if (next) onTab(tab);
        else onClose();
      }}
    >
      <DrawerBackdrop className="fixed inset-0 z-50 bg-[rgba(6,16,30,0.55)] backdrop-blur-[2px]" />
      <DrawerContent
        initialFocus="content"
        className="relative ml-auto flex h-full w-full max-w-[560px] flex-col border-l border-line-strong bg-panel text-foreground shadow-2xl outline-none after:absolute after:inset-y-0 after:left-full after:w-24 after:bg-panel after:content-['']"
      >
        <header className="flex items-start gap-3 border-b border-line px-5 py-4">
          <div>
            <DrawerTitle className="text-[15px] font-semibold tracking-tight">Connect a client to the hub</DrawerTitle>
            <DrawerDescription className="mt-0.5 text-[12px] text-muted-foreground">
              Same coordinator, three front doors. Every call shows up in the envelope stream.
            </DrawerDescription>
          </div>
          <DrawerClose
            aria-label="Close"
            className="ml-auto rounded-md p-1.5 text-faint transition hover:bg-raised hover:text-ink"
          >
            <X className="size-4" />
          </DrawerClose>
        </header>

        <Tabs
          value={tab}
          onValueChange={(value) => {
            if (isConnectTab(value)) onTab(value);
          }}
          className="flex min-h-0 flex-1 flex-col"
        >
          <TabsList aria-label="Client protocol" className="relative flex gap-1 border-b border-line px-3 py-2">
            <TabsIndicator className="absolute top-(--active-tab-top) left-(--active-tab-left) z-0 h-(--active-tab-height) w-(--active-tab-width) rounded-md bg-raised ring-1 ring-line-strong transition-[left,width] duration-200 not-data-visible:hidden" />
            {TABS.map((t) => (
              <TabsTab
                key={t.id}
                value={t.id}
                className="relative z-10 inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px] text-muted-foreground transition outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/50 data-selected:text-ink"
              >
                {t.icon}
                {t.label}
              </TabsTab>
            ))}
          </TabsList>

          {TABS.map((t) => (
            <TabsPanel key={t.id} value={t.id} className="scroll-quiet min-h-0 flex-1 space-y-5 overflow-y-auto p-5 outline-none">
              <div className="flex items-center gap-2 rounded-lg border border-line bg-canvas px-3 py-2">
                <ProtocolBadge protocol={t.id} />
                <code className="truncate font-mono text-[12px] text-muted-foreground">{t.endpoint}</code>
                {t.endpoint.startsWith("/") ? (
                  <CopyButton
                    value={`${origin}${t.endpoint}`}
                    label="Copy URL"
                    className="ml-auto"
                    onCopied={() => copied(t.id, "endpoint")}
                  />
                ) : null}
              </div>
              {snippetsFor(t.id, origin).map((snippet) => (
                <section key={snippet.title}>
                  <div className="mb-1.5 min-w-0">
                    <h3 className="text-[13px] font-semibold text-ink">{snippet.title}</h3>
                    <p className="text-[12.5px] leading-relaxed text-ink-3">{snippet.hint}</p>
                  </div>
                  <CodeBlock code={snippet.code} language={snippet.language}>
                    <CodeBlockCopyButton onCopy={() => copied(t.id, snippet.title)} />
                  </CodeBlock>
                </section>
              ))}
            </TabsPanel>
          ))}
        </Tabs>
      </DrawerContent>
    </Drawer>
  );
}

/** What each front door's endpoint row shows and copies. */
export function endpointFor(tab: ConnectTab, origin: string): string {
  switch (tab) {
    case "acp":
      return `eve acp --url ${origin}/eve/hub`;
    case "mcp":
      return `${origin}${BRIDGE_ROUTES.hubMcp}`;
    case "a2a":
      return `${origin}/.well-known/agent-card.json`;
  }
}

const DECK_TABS: readonly { id: ConnectTab; label: string }[] = [
  { id: "acp", label: "Zed ACP" },
  { id: "mcp", label: "MCP" },
  { id: "a2a", label: "Agent Card" },
];

/**
 * Inline connect deck: the same three front doors as the drawer, one primary snippet each, with
 * Copy URL and Copy snippet. "All snippets" opens the drawer for the longer recipes. ui-sdk Tabs
 * keeps it operable by the page's agent bridge.
 */
export function ConnectDeck({
  tab,
  origin,
  onTab,
  onOpenDrawer,
}: {
  readonly tab: ConnectTab;
  readonly origin: string;
  readonly onTab: (tab: ConnectTab) => void;
  readonly onOpenDrawer: () => void;
}) {
  const copied = (protocol: ConnectTab, snippet: string) => track("protocol_connect_copied", { protocol, snippet });
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => {
        if (isConnectTab(value)) onTab(value);
      }}
    >
      <TabsList
        aria-label="Client protocol"
        className="relative isolate grid grid-cols-3 gap-0.5 rounded-lg border border-line-strong bg-deck p-0.5"
      >
        <TabsIndicator className="absolute top-(--active-tab-top) left-(--active-tab-left) -z-10 h-(--active-tab-height) w-(--active-tab-width) rounded-md bg-raise shadow-[inset_0_0_0_1px_var(--line-2)] transition-[left,width] duration-200 not-data-visible:hidden" />
        {DECK_TABS.map((t) => (
          <TabsTab
            key={t.id}
            value={t.id}
            className="inline-flex min-h-[30px] cursor-pointer items-center justify-center gap-1.5 rounded-md px-1.5 py-1 text-[13px] font-medium whitespace-nowrap text-ink-2 transition-colors outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ring data-selected:text-ink max-[480px]:text-[12.5px]"
          >
            <LaneSwatch protocol={t.id} />
            {t.label}
          </TabsTab>
        ))}
      </TabsList>
      {DECK_TABS.map((t) => {
        const endpoint = endpointFor(t.id, origin);
        const snippet = snippetsFor(t.id, origin)[0]!;
        return (
          <TabsPanel key={t.id} value={t.id} className="outline-none">
            <div className="mt-2 flex items-center gap-2 rounded-md border border-line bg-deck px-2 py-1.5">
              <ProtocolBadge protocol={t.id} />
              <code className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink-2" title={endpoint}>
                {endpoint}
              </code>
              <CopyButton value={endpoint} label="Copy URL" onCopied={() => copied(t.id, "endpoint")} />
            </div>
            <div className="mt-2.5 flex items-center gap-2">
              <h3 className="min-w-0 flex-1 text-[13px] font-semibold">{snippet.title}</h3>
              <CopyButton value={snippet.code} label="Copy snippet" onCopied={() => copied(t.id, snippet.title)} />
            </div>
            <p className="mt-0.5 mb-2 text-[12.5px] text-ink-3">{snippet.hint}</p>
            <CodeView code={snippet.code} label={`${snippet.title} snippet`} maxHeight="10rem" />
            <button type="button" onClick={onOpenDrawer} className={cn(studioButton, studioButtonSm, "mt-2 bg-transparent")}>
              <PanelRight /> All snippets for {t.label}
            </button>
          </TabsPanel>
        );
      })}
    </Tabs>
  );
}
