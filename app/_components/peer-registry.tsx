"use client";

import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { ChevronRight, Link2, LoaderCircle, Plus, Trash2, Zap } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { RegisteredPeer, RegisterPeerRequest } from "@/lib/contracts";

import { relativeTime, slugFromUrl, toolNameForSlug } from "./protocol-meta";
import { CopyButton, JsonView, ProtocolBadge, StatusBadge } from "./ui";

export interface PeerPreset {
  readonly slug: string;
  readonly name: string;
  readonly path: string;
  readonly blurb: string;
}

type Result = { ok: true } | { ok: false; error: string };

export function PeerRegistry({
  peers,
  presets,
  expandedSlug,
  onExpand,
  registerPeer,
  removePeer,
}: {
  readonly peers: readonly RegisteredPeer[];
  readonly presets: readonly PeerPreset[];
  readonly expandedSlug: string | null;
  readonly onExpand: (slug: string | null) => void;
  readonly registerPeer: (request: RegisterPeerRequest) => Promise<Result>;
  readonly removePeer: (slug: string) => Promise<Result>;
}) {
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const derivedSlug = slug.trim() || (url.trim() ? slugFromUrl(url.trim()) : "");
  const previewTool = derivedSlug ? toolNameForSlug(derivedSlug) : "a2a_<slug>";

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 2600);
    return () => clearTimeout(t);
  }, [notice]);

  async function submit(request: RegisterPeerRequest, key: string) {
    setPending(key);
    setError(null);
    const result = await registerPeer(request);
    setPending(null);
    if (result.ok) {
      setNotice(`Registered ${request.name ?? request.slug ?? request.url}. The hub probes its Agent Card and exposes ${toolNameForSlug(request.slug ?? slugFromUrl(request.url))}.`);
      return true;
    }
    setError(result.error);
    return false;
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = url.trim();
    if (!trimmed) {
      setError("Enter the peer's A2A endpoint or Agent Card URL.");
      return;
    }
    const isWorkspacePath = trimmed.startsWith("/") && !trimmed.startsWith("//");
    if (!isWorkspacePath) {
      try {
        new URL(trimmed);
      } catch {
        setError("Use an absolute https URL, or a workspace path such as /eve/analyst/v1/a2a.");
        return;
      }
    }
    const ok = await submit(
      {
        url: trimmed,
        ...(slug.trim() ? { slug: slug.trim() } : {}),
        ...(name.trim() ? { name: name.trim() } : {}),
      },
      "form",
    );
    if (ok) {
      setUrl("");
      setName("");
      setSlug("");
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <form onSubmit={(e) => void onSubmit(e)} className="space-y-2.5 border-b border-line p-4">
        <label className="block">
          <span className="mb-1 block text-[11px] font-medium tracking-wide text-muted-foreground uppercase">Peer URL</span>
          <div className="flex gap-2">
            <div className="relative min-w-0 flex-1">
              <Link2 className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" />
              <Input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://agent.example.com/eve/v1/a2a  or  /eve/<agent>/v1/a2a"
                spellCheck={false}
                autoComplete="off"
                aria-invalid={error !== null && pending === null ? true : undefined}
                className="h-9 rounded-lg pr-3 pl-8 font-mono text-[12px]"
              />
            </div>
            <Button type="submit" size="lg" disabled={pending !== null} className="rounded-lg">
              {pending === "form" ? <LoaderCircle className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
              Register
            </Button>
          </div>
        </label>
        <div className="grid grid-cols-2 gap-2">
          <Input
            aria-label="Display name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Display name (optional)"
            className="rounded-lg text-[12px]"
          />
          <Input
            aria-label="Slug"
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            placeholder={derivedSlug ? `slug · ${derivedSlug}` : "slug (optional)"}
            spellCheck={false}
            className="rounded-lg font-mono text-[12px]"
          />
        </div>
        <p className="text-[11px] text-faint">
          The hub wraps each peer with <code className="text-muted-foreground">defineDynamic</code> as{" "}
          <code className="rounded bg-raised px-1 py-px font-mono text-p-a2a">{previewTool}</code>
        </p>

        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <span className="mr-0.5 text-[11px] text-faint">Workspace presets</span>
          {presets.map((preset) => {
            const registered = peers.some((p) => p.slug === preset.slug);
            return (
              <button
                key={preset.slug}
                type="button"
                title={registered ? `Show ${preset.name}` : `Register ${preset.path}`}
                disabled={pending !== null && pending !== preset.slug}
                onClick={() => {
                  if (registered) {
                    onExpand(preset.slug);
                    return;
                  }
                  // Relative on purpose: the hub only recognises a built-in workspace member (and
                  // restores it even when no card is served under its mount) for `/eve/<agent>/…`.
                  void submit({ url: preset.path, slug: preset.slug, name: preset.name }, preset.slug);
                }}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] transition disabled:opacity-40 ${
                  registered
                    ? "border-ok/30 bg-ok/5 text-ok hover:border-ok/60"
                    : "border-line bg-raised text-muted-foreground hover:border-p-a2a/50 hover:text-ink"
                }`}
              >
                {pending === preset.slug ? (
                  <LoaderCircle className="size-3 animate-spin" />
                ) : registered ? (
                  <span className="size-1.5 rounded-full bg-ok" />
                ) : (
                  <Zap className="size-3" />
                )}
                {preset.path}
              </button>
            );
          })}
        </div>

        {error ? (
          <p role="alert" className="animate-fade-in rounded-lg border border-bad/30 bg-bad/5 px-2.5 py-1.5 text-[11.5px] text-bad">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className="animate-fade-in rounded-lg border border-ok/25 bg-ok/5 px-2.5 py-1.5 text-[11.5px] text-ok">
            {notice}
          </p>
        ) : null}
      </form>

      <ul className="scroll-quiet min-h-0 flex-1 divide-y divide-line overflow-y-auto">
        {peers.length === 0 ? (
          <li className="px-4 py-8 text-center">
            <p className="text-[12.5px] text-muted-foreground">No peers registered yet.</p>
            <p className="mt-1 text-[11.5px] text-faint">
              Use a preset above to wire analyst or verifier in one click, or paste any A2A endpoint.
            </p>
          </li>
        ) : (
          peers.map((peer) => (
            <PeerRow
              key={peer.slug}
              peer={peer}
              expanded={expandedSlug === peer.slug}
              onExpandedChange={(open) => onExpand(open ? peer.slug : expandedSlug === peer.slug ? null : expandedSlug)}
              onRemove={removePeer}
            />
          ))
        )}
      </ul>
    </div>
  );
}

/**
 * One expandable peer card. The ui-sdk Collapsible is controlled by the registry, so the graph's
 * "inspect peer" can open a card from outside; the panel animates `--collapsible-panel-height`.
 */
function PeerRow({
  peer,
  expanded,
  onExpandedChange,
  onRemove,
}: {
  readonly peer: RegisteredPeer;
  readonly expanded: boolean;
  readonly onExpandedChange: (open: boolean) => void;
  readonly onRemove: (slug: string) => Promise<Result>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const row = useRef<HTMLLIElement>(null);
  const now = Date.now();

  useEffect(() => {
    if (expanded) row.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [expanded]);
  useEffect(() => {
    if (!confirming) return;
    const t = setTimeout(() => setConfirming(false), 3000);
    return () => clearTimeout(t);
  }, [confirming]);

  async function remove() {
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setRemoving(true);
    setError(null);
    const result = await onRemove(peer.slug);
    setRemoving(false);
    setConfirming(false);
    if (!result.ok) setError(result.error);
  }

  const skills = peer.card?.skills ?? [];

  return (
    <li ref={row}>
      <Collapsible
        open={expanded}
        onOpenChange={(open) => onExpandedChange(open)}
        className="transition-colors hover:bg-raised/40 data-open:bg-raised/60 data-open:hover:bg-raised/60"
      >
        <div className="flex items-center gap-2 px-4 py-3">
          <CollapsibleTrigger
            aria-label={`${peer.name || peer.slug} details`}
            className="group flex min-w-0 flex-1 items-center gap-2.5 text-left focus-visible:outline-none"
          >
            <ChevronRight className="size-3.5 shrink-0 text-faint transition-transform group-data-open:rotate-90" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate text-[13px] font-medium text-ink">{peer.name || peer.slug}</span>
                <ProtocolBadge protocol={peer.protocol} size="xs" />
              </div>
              <div className="mt-0.5 flex items-center gap-2 font-mono text-[10.5px] text-faint">
                <span className="text-p-a2a">{peer.generatedToolName}</span>
                <span>·</span>
                <span>
                  {skills.length} skill{skills.length === 1 ? "" : "s"}
                </span>
                <span>·</span>
                <span title={peer.lastProbedAt}>probed {relativeTime(peer.lastProbedAt, now)}</span>
              </div>
            </div>
          </CollapsibleTrigger>
          <StatusBadge status={peer.status} />
          <Button
            type="button"
            size="sm"
            variant={confirming ? "destructive" : "secondary"}
            onClick={() => void remove()}
            disabled={removing}
            aria-label={confirming ? `Confirm removing ${peer.slug}` : `Remove ${peer.slug}`}
            className={confirming ? "" : "hover:border-bad/40 hover:text-bad"}
          >
            {removing ? <LoaderCircle className="size-3 animate-spin" /> : <Trash2 className="size-3" />}
            {confirming ? "Confirm" : null}
          </Button>
        </div>
        {error ? <p className="px-4 pb-2 text-[11.5px] text-bad">{error}</p> : null}

        <CollapsiblePanel className="h-(--collapsible-panel-height) overflow-hidden transition-[height] duration-200 ease-out data-ending-style:h-0 data-starting-style:h-0">
          <div className="space-y-3 px-4 pb-4">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg border border-line bg-canvas p-3 text-[11.5px]">
              <dt className="text-faint">RPC</dt>
              <dd className="flex min-w-0 items-center gap-2">
                <span className="truncate font-mono text-muted-foreground" title={peer.rpcUrl}>
                  {peer.rpcUrl}
                </span>
                <CopyButton value={peer.rpcUrl} label="" className="ml-auto !px-1.5" />
              </dd>
              <dt className="text-faint">Card</dt>
              <dd className="flex min-w-0 items-center gap-2">
                <a
                  href={peer.cardUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="truncate font-mono text-muted-foreground underline-offset-2 hover:text-ink hover:underline"
                >
                  {peer.cardUrl}
                </a>
              </dd>
              <dt className="text-faint">Tool</dt>
              <dd className="flex items-center gap-2">
                <code className="font-mono text-p-a2a">{peer.generatedToolName}</code>
                <CopyButton value={peer.generatedToolName} label="" className="ml-auto !px-1.5" />
              </dd>
              <dt className="text-faint">Version</dt>
              <dd className="font-mono text-muted-foreground">{peer.card?.version ?? "—"}</dd>
              <dt className="text-faint">Registered</dt>
              <dd className="text-muted-foreground" title={peer.registeredAt}>
                {relativeTime(peer.registeredAt, now)}
              </dd>
            </dl>

            {peer.card?.description ? (
              <p className="text-[12px] leading-relaxed text-muted-foreground">{peer.card.description}</p>
            ) : null}

            <Tabs defaultValue="skills" className="space-y-3">
              <TabsList
                aria-label={`${peer.name || peer.slug} Agent Card`}
                className="flex gap-1 rounded-lg border border-line bg-canvas p-0.5 text-[11.5px]"
              >
                <TabsTab
                  value="skills"
                  className="flex-1 rounded-md px-2 py-1 text-faint transition outline-none hover:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-selected:bg-raised data-selected:text-ink data-selected:shadow-sm"
                >
                  Skills ({skills.length})
                </TabsTab>
                <TabsTab
                  value="card"
                  className="flex-1 rounded-md px-2 py-1 text-faint transition outline-none hover:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-selected:bg-raised data-selected:text-ink data-selected:shadow-sm"
                >
                  Agent Card JSON
                </TabsTab>
              </TabsList>
              <TabsPanel value="skills" className="outline-none">
                {skills.length === 0 ? (
                  <p className="text-[11.5px] text-faint">This Agent Card advertises no skills.</p>
                ) : (
                  <ul className="space-y-1.5">
                    {skills.map((skill) => (
                      <li key={skill.id} className="rounded-lg border border-line bg-canvas px-3 py-2">
                        <div className="flex items-center gap-2">
                          <span className="text-[12px] font-medium text-ink">{skill.name}</span>
                          <code className="font-mono text-[10px] text-faint">{skill.id}</code>
                        </div>
                        {skill.description ? (
                          <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted-foreground">
                            {skill.description}
                          </p>
                        ) : null}
                        {skill.tags && skill.tags.length > 0 ? (
                          <div className="mt-1.5 flex flex-wrap gap-1">
                            {skill.tags.map((tag) => (
                              <span key={tag} className="rounded bg-raised px-1.5 py-px font-mono text-[10px] text-faint">
                                {tag}
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </TabsPanel>
              <TabsPanel value="card" className="outline-none">
                <JsonView value={peer.card} />
              </TabsPanel>
            </Tabs>
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </li>
  );
}
