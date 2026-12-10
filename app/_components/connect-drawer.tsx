"use client";

import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerDescription, DrawerTitle } from "@ui-sdk/react/drawer";
import { Tabs, TabsIndicator, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { track } from "@vercel/analytics";

import { CodeBlock, CodeBlockCopyButton } from "@/components/ai-elements/code-block";
import { BRIDGE_ROUTES } from "@/lib/contracts";
import { CopyButton, Swatch } from "./ui";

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

const TABS: readonly { id: ConnectTab; label: string; endpoint: string }[] = [
  { id: "acp", label: "Zed over ACP", endpoint: "eve acp (stdio)" },
  { id: "mcp", label: "MCP clients", endpoint: BRIDGE_ROUTES.hubMcp },
  { id: "a2a", label: "A2A Agent Card", endpoint: BRIDGE_ROUTES.hubA2A },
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
      <DrawerBackdrop className="drawer-backdrop" />
      <DrawerContent initialFocus="content" className="drawer">
        <header className="drawer-head">
          <div>
            <DrawerTitle className="drawer-title">
              Connect a client. <span>Same hub, three front doors.</span>
            </DrawerTitle>
            <DrawerDescription className="drawer-desc">Every call lands in the envelope column as it happens.</DrawerDescription>
          </div>
          <DrawerClose aria-label="Close" className="drawer-close">
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
              <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
            <kbd>Esc</kbd>
          </DrawerClose>
        </header>

        <Tabs
          value={tab}
          onValueChange={(value) => {
            if (isConnectTab(value)) onTab(value);
          }}
          className="drawer-tabs"
        >
          <TabsList aria-label="Client protocol" className="tablist">
            <TabsIndicator className="tab-bar" />
            {TABS.map((t) => (
              <TabsTab key={t.id} value={t.id} className="tab">
                <Swatch protocol={t.id} />
                {t.label}
              </TabsTab>
            ))}
          </TabsList>

          {TABS.map((t) => (
            <TabsPanel key={t.id} value={t.id} className="drawer-body scroll-quiet">
              <p className="endpoint">
                <code>{t.endpoint.startsWith("/") ? `${origin}${t.endpoint}` : t.endpoint}</code>
                {t.endpoint.startsWith("/") ? (
                  <CopyButton value={`${origin}${t.endpoint}`} label="Copy URL" onCopied={() => copied(t.id, "endpoint")} />
                ) : null}
              </p>
              {snippetsFor(t.id, origin).map((snippet) => (
                <section key={snippet.title} className="snippet">
                  <h3>{snippet.title}</h3>
                  <p>{withCode(snippet.hint)}</p>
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

/** Hints mark commands and headers with backticks; show them as inline code, not literal ticks. */
function withCode(text: string) {
  return text.split("`").map((part, i) => (i % 2 === 1 ? <code key={i}>{part}</code> : part));
}
