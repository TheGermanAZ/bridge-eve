"use client";

import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { ChevronRight, LoaderCircle, Plus, Trash2, Zap } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { slugifyPeerName } from "@/lib/a2a-helpers";
import type { RegisteredPeer, RegisterPeerRequest } from "@/lib/contracts";
import { cn } from "@/lib/utils";

import { relativeTime, slugFromUrl, toolNameForSlug } from "./protocol-meta";
import { CopyButton, JsonView, StatusBadge, studioButton, studioButtonSm } from "./ui";

export interface PeerPreset {
  readonly slug: string;
  readonly name: string;
  readonly path: string;
  readonly blurb: string;
}

type Result = { ok: true } | { ok: false; error: string };

const inputClass =
  "min-h-8 w-full rounded-md border border-line-strong bg-deck px-2.5 py-1 font-mono text-[12.5px] text-ink placeholder:text-ink-3 aria-invalid:border-bad";

function isExternal(peer: RegisteredPeer): boolean {
  return peer.status !== "local-built-in";
}

/**
 * Collapsible peer registry: every A2A peer the hub can call, its generated `a2a_<slug>` tool, its
 * Agent Card skills, and a form to register or remove external peers. Register and remove go
 * through the TanStack mutations in `use-mesh.ts` (remove is optimistic with rollback).
 */
export function PeerRegistry({
  open,
  onOpenChange,
  peers,
  presets,
  expandedSlug,
  onExpand,
  registerPeer,
  removePeer,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly peers: readonly RegisteredPeer[];
  readonly presets: readonly PeerPreset[];
  readonly expandedSlug: string | null;
  readonly onExpand: (slug: string | null) => void;
  readonly registerPeer: (request: RegisterPeerRequest) => Promise<Result>;
  readonly removePeer: (slug: string) => Promise<Result>;
}) {
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const urlInput = useRef<HTMLInputElement>(null);

  const derivedSlug = name.trim() ? slugifyPeerName(name.trim()) : url.trim() ? slugFromUrl(url.trim()) : "";
  const previewTool = derivedSlug ? toolNameForSlug(derivedSlug) : null;

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 3200);
    return () => clearTimeout(t);
  }, [notice]);

  async function submit(request: RegisterPeerRequest, key: string) {
    setPending(key);
    setError(null);
    const result = await registerPeer(request);
    setPending(null);
    if (result.ok) {
      const slug = request.slug ?? slugFromUrl(request.url);
      setNotice(`Registered ${request.name ?? slug}. The hub probed its Agent Card and exposes ${toolNameForSlug(slug)}.`);
      onExpand(slug);
      return true;
    }
    setError(result.error);
    return false;
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = url.trim();
    const fail = (message: string) => {
      setError(message);
      urlInput.current?.focus();
    };
    if (!trimmed) return fail("Enter the peer's A2A endpoint or Agent Card URL.");
    const isWorkspacePath = trimmed.startsWith("/") && !trimmed.startsWith("//");
    if (!isWorkspacePath) {
      try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("scheme");
      } catch {
        return fail("Use an absolute https URL, or a workspace path such as /eve/analyst/v1/a2a.");
      }
    }
    const slug = name.trim() ? slugifyPeerName(name.trim()) : undefined;
    if (slug && peers.some((p) => p.slug === slug)) {
      return fail(`A peer named ${slug} is already registered. Pick another display name.`);
    }
    const ok = await submit(
      { url: trimmed, ...(slug ? { slug } : {}), ...(name.trim() ? { name: name.trim() } : {}) },
      "form",
    );
    if (ok) {
      setUrl("");
      setName("");
    }
  }

  return (
    <Collapsible
      open={open}
      onOpenChange={onOpenChange}
      className="rounded-lg border border-line-strong bg-panel shadow-panel"
    >
      <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-2 px-3 py-2.5 text-left data-open:border-b data-open:border-line">
        <ChevronRight className="size-3.5 shrink-0 text-ink-3 transition-transform duration-200 group-data-open:rotate-90" />
        <h2 className="text-[14px] font-semibold">Peer registry</h2>
        <span className="ml-auto font-mono text-[12px] text-ink-3">{peers.length} registered</span>
      </CollapsibleTrigger>
      <CollapsiblePanel className="h-(--collapsible-panel-height) overflow-hidden transition-[height] duration-200 ease-out data-ending-style:h-0 data-starting-style:h-0">
        <ul className="scroll-quiet max-h-[420px] overflow-y-auto">
          {peers.length === 0 ? (
            <li className="border-b border-line px-3 py-3 text-[13px] text-ink-3">
              No peers registered yet. Wire analyst or verifier with a preset below, or paste any A2A endpoint.
            </li>
          ) : (
            peers.map((peer) => (
              <PeerRow
                key={peer.slug}
                peer={peer}
                expanded={expandedSlug === peer.slug}
                onExpandedChange={(isOpen) =>
                  onExpand(isOpen ? peer.slug : expandedSlug === peer.slug ? null : expandedSlug)
                }
                onRemove={async (slug) => {
                  const result = await removePeer(slug);
                  if (result.ok) setNotice(`Removed ${slug}. The hub no longer exposes ${toolNameForSlug(slug)}.`);
                  return result;
                }}
              />
            ))
          )}
        </ul>

        <form onSubmit={(e) => void onSubmit(e)} noValidate className="grid gap-1.5 px-3 py-2.5">
          <label htmlFor="peer-url" className="text-[12.5px] font-semibold text-ink-2">
            Register an external A2A peer
          </label>
          <input
            id="peer-url"
            ref={urlInput}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://agent.example.com/eve/v1/a2a"
            spellCheck={false}
            autoComplete="off"
            aria-invalid={error !== null ? true : undefined}
            aria-describedby="peer-tool-preview"
            className={inputClass}
          />
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1.5">
            <input
              aria-label="Display name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Display name (optional)"
              spellCheck={false}
              autoComplete="off"
              className={inputClass}
            />
            <button type="submit" disabled={pending !== null} className={studioButton}>
              {pending === "form" ? <LoaderCircle className="animate-spin" /> : <Plus />}
              Register peer
            </button>
          </div>
          <p id="peer-tool-preview" className="text-[12.5px] text-ink-3">
            {previewTool ? (
              <>
                The hub will expose this peer as <code className="font-mono text-p-a2a">{previewTool}</code>.
              </>
            ) : (
              <>
                The hub wraps each peer as a generated tool named <code className="font-mono">a2a_&lt;slug&gt;</code>.
              </>
            )}
          </p>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[12.5px] text-ink-3">Workspace presets</span>
            {presets.map((preset) => {
              const registered = peers.some((p) => p.slug === preset.slug);
              return (
                <button
                  key={preset.slug}
                  type="button"
                  title={registered ? `Show ${preset.name}` : `Register ${preset.path}: ${preset.blurb}`}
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
                  className={cn(studioButton, studioButtonSm, "font-mono text-[12px]", registered && "border-ok text-ok")}
                >
                  {pending === preset.slug ? (
                    <LoaderCircle className="animate-spin" />
                  ) : registered ? (
                    <span className="size-[7px] rounded-full bg-ok" />
                  ) : (
                    <Zap />
                  )}
                  {preset.path}
                </button>
              );
            })}
          </div>

          {error ? (
            <p role="alert" className="text-[12.5px] text-bad">
              {error}
            </p>
          ) : null}
          <p role="status" aria-live="polite" className={cn("text-[12.5px] text-ok", !notice && "sr-only")}>
            {notice ?? ""}
          </p>
        </form>
      </CollapsiblePanel>
    </Collapsible>
  );
}

/**
 * One expandable peer. The ui-sdk Collapsible is controlled by the registry, so the schematic's
 * "Inspect Agent Card" can open a peer from outside.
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
  const external = isExternal(peer);

  useEffect(() => {
    if (expanded) row.current?.scrollIntoView({ block: "nearest" });
  }, [expanded]);
  useEffect(() => {
    if (!confirming) return;
    const t = setTimeout(() => setConfirming(false), 4000);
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

  const skills = peer.card.skills;

  return (
    <li ref={row} className="border-b border-line">
      <Collapsible open={expanded} onOpenChange={onExpandedChange}>
        <CollapsibleTrigger
          aria-label={`${peer.name || peer.slug} details`}
          className="group flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left hover:bg-raise"
        >
          <ChevronRight className="size-3.5 shrink-0 text-ink-3 transition-transform duration-200 group-data-open:rotate-90" />
          <strong className="truncate font-semibold">{peer.name || peer.slug}</strong>
          <span className="truncate font-mono text-[12px] text-p-a2a">{peer.generatedToolName}</span>
          <span className={cn("ml-auto shrink-0 text-[12px]", external ? "text-warn" : "text-ink-3")}>
            {external ? "outside trust zone" : "workspace"}
          </span>
        </CollapsibleTrigger>
        <CollapsiblePanel className="h-(--collapsible-panel-height) overflow-hidden transition-[height] duration-200 ease-out data-ending-style:h-0 data-starting-style:h-0">
          <div className="space-y-2 px-3 pt-0.5 pb-2.5 pl-[34px]">
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px]">
              <dt className="text-ink-3">RPC</dt>
              <dd className="font-mono text-[12px] [overflow-wrap:anywhere]">{peer.rpcUrl}</dd>
              <dt className="text-ink-3">Card</dt>
              <dd className="font-mono text-[12px] [overflow-wrap:anywhere]">
                <a href={peer.cardUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-p-a2a">
                  {peer.cardUrl}
                </a>
              </dd>
              <dt className="text-ink-3">Tool</dt>
              <dd className="font-mono text-[12px]">{peer.generatedToolName}</dd>
              <dt className="text-ink-3">Version</dt>
              <dd className="font-mono text-[12px]">{peer.card.version ? `A2A card ${peer.card.version}` : "not stated"}</dd>
              <dt className="text-ink-3">Status</dt>
              <dd>
                <StatusBadge status={peer.status} />{" "}
                <span className="text-[12px] text-ink-3" title={peer.lastProbedAt}>
                  probed {relativeTime(peer.lastProbedAt, now)}
                </span>
              </dd>
              <dt className="text-ink-3">Skills</dt>
              <dd>
                {skills.length > 0 ? (
                  <span className="flex flex-wrap gap-1">
                    {skills.map((skill) => (
                      <span
                        key={skill.id}
                        title={skill.description ?? skill.name}
                        className="rounded-[4px] border border-line-strong px-1.5 py-px font-mono text-[11.5px] text-ink-2"
                      >
                        {skill.id}
                      </span>
                    ))}
                  </span>
                ) : (
                  "This Agent Card advertises no skills."
                )}
              </dd>
            </dl>
            {peer.card.description ? <p className="text-[12.5px] text-ink-2">{peer.card.description}</p> : null}
            <details className="group/card">
              <summary className="cursor-pointer text-[12.5px] text-ink-2 hover:text-ink">Agent Card JSON</summary>
              <div className="mt-1.5">
                <JsonView value={peer.card} label={`${peer.slug} Agent Card`} maxHeight="12rem" />
              </div>
            </details>
            <div className="flex flex-wrap gap-1.5">
              <CopyButton value={peer.generatedToolName} label="Copy tool name" />
              <button
                type="button"
                onClick={() => void remove()}
                disabled={removing}
                data-agent-confirm=""
                className={cn(studioButton, studioButtonSm, "border-bad text-bad")}
              >
                {removing ? <LoaderCircle className="animate-spin" /> : <Trash2 />}
                {confirming ? `Confirm removing ${peer.name || peer.slug}` : "Remove peer"}
              </button>
            </div>
            {error ? (
              <p role="alert" className="text-[12.5px] text-bad">
                {error}
              </p>
            ) : null}
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </li>
  );
}
