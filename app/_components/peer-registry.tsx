"use client";

import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { slugifyPeerName } from "@/lib/a2a-helpers";
import type { RegisteredPeer, RegisterPeerRequest } from "@/lib/contracts";
import { cn } from "@/lib/utils";

import { relativeTime, slugFromUrl, toolNameForSlug } from "./protocol-meta";
import { CopyButton, JsonView } from "./ui";

export interface PeerPreset {
  readonly slug: string;
  readonly name: string;
  readonly path: string;
  readonly blurb: string;
}

type Result = { ok: true; peer?: RegisteredPeer } | { ok: false; error: string };

function isExternal(peer: RegisteredPeer): boolean {
  return peer.status !== "local-built-in";
}

/**
 * The peer registry: every agent the hub can call, its generated tool, its Agent Card skills, and
 * a form to register or remove external peers. Register and remove go through the TanStack
 * mutations in `use-mesh.ts` (remove is optimistic with rollback).
 */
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
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const urlInput = useRef<HTMLInputElement>(null);

  // With a display name the slug is known now; otherwise the hub takes it from the Agent Card's name.
  const previewTool = name.trim() ? toolNameForSlug(slugifyPeerName(name.trim())) : null;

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
      const slug = result.peer?.slug ?? request.slug ?? slugFromUrl(request.url);
      const label = result.peer?.card.name ?? request.name ?? slug;
      setNotice(`Registered ${label}. The hub read its Agent Card and exposes ${result.peer?.generatedToolName ?? toolNameForSlug(slug)}.`);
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

  const missing = presets.filter((preset) => !peers.some((p) => p.slug === preset.slug));

  return (
    <div className="registry">
      <ul className="peers">
        {peers.length === 0 ? (
          <li className="empty">No peers registered yet. Wire analyst or verifier below, or paste any A2A endpoint.</li>
        ) : (
          peers.map((peer) => (
            <PeerRow
              key={peer.slug}
              peer={peer}
              expanded={expandedSlug === peer.slug}
              onExpandedChange={(isOpen) => onExpand(isOpen ? peer.slug : expandedSlug === peer.slug ? null : expandedSlug)}
              onRemove={async (slug) => {
                const result = await removePeer(slug);
                if (result.ok) setNotice(`Removed ${slug}. The hub no longer exposes ${toolNameForSlug(slug)}.`);
                return result;
              }}
            />
          ))
        )}
      </ul>

      <form onSubmit={(e) => void onSubmit(e)} noValidate className="register">
        <label htmlFor="peer-url">Register an external A2A peer</label>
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
          className="field mono"
        />
        <div className="register-row">
          <input
            aria-label="Display name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Display name (optional)"
            spellCheck={false}
            autoComplete="off"
            className="field"
          />
          <button type="submit" disabled={pending !== null} className="btn outline">
            {pending === "form" ? "Registering" : "Register peer"}
          </button>
        </div>
        <p id="peer-tool-preview" className="hint">
          {previewTool ? (
            <>
              The hub will expose this peer as <code>{previewTool}</code>.
            </>
          ) : url.trim() ? (
            <>
              The hub reads the Agent Card and names the tool after it, as <code>a2a_&lt;card name&gt;</code>.
            </>
          ) : (
            <>
              The hub wraps each peer as a generated tool named <code>a2a_&lt;slug&gt;</code>.
            </>
          )}
        </p>
        {missing.length > 0 ? (
          <p className="hint">
            Workspace agents not wired yet:{" "}
            {missing.map((preset, i) => (
              <span key={preset.slug}>
                {i > 0 ? ", " : null}
                <button
                  type="button"
                  className="linkbtn"
                  title={`Register ${preset.path}: ${preset.blurb}`}
                  disabled={pending !== null}
                  // Relative on purpose: the hub only recognises a built-in workspace member (and
                  // restores it even when no card is served under its mount) for `/eve/<agent>/…`.
                  onClick={() => void submit({ url: preset.path, slug: preset.slug, name: preset.name }, preset.slug)}
                >
                  {pending === preset.slug ? `Wiring ${preset.name}` : preset.name}
                </button>
              </span>
            ))}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="hint err">
            {error}
          </p>
        ) : null}
        <p role="status" aria-live="polite" className={cn("hint ok", !notice && "sr-only")}>
          {notice ?? ""}
        </p>
      </form>
    </div>
  );
}

/**
 * One expandable peer. The ui-sdk Collapsible is controlled by the registry, so selecting a peer
 * on the mesh can open it from outside.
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
  const status = peer.status === "unreachable" ? "unreachable" : external ? "outside the zone" : "in the workspace";

  return (
    <li ref={row} id={`peer-${peer.slug}`}>
      <Collapsible open={expanded} onOpenChange={onExpandedChange}>
        <CollapsibleTrigger aria-label={`${peer.card.name || peer.name} details`} className="peer">
          <span className="peer-name">{peer.card.name || peer.name}</span>
          <code className="peer-tool">{peer.generatedToolName}</code>
          <span className={cn("peer-status", peer.status === "unreachable" && "down")}>{status}</span>
        </CollapsibleTrigger>
        <CollapsiblePanel className="peer-panel">
          <div className="detail">
            <dl>
              <dt>RPC</dt>
              <dd>
                <code>{peer.rpcUrl}</code>
              </dd>
              <dt>Card</dt>
              <dd>
                <a href={peer.cardUrl} target="_blank" rel="noreferrer" className="link">
                  <code>{peer.cardUrl}</code>
                </a>
              </dd>
              <dt>Version</dt>
              <dd>{peer.card.version ? `A2A card ${peer.card.version}` : "Not stated"}</dd>
              <dt>Probed</dt>
              <dd title={peer.lastProbedAt}>{relativeTime(peer.lastProbedAt, now)}</dd>
              <dt>Skills</dt>
              <dd>{skills.length > 0 ? skills.map((skill) => skill.id).join(", ") : "This Agent Card advertises no skills."}</dd>
              {peer.card.description ? (
                <>
                  <dt>About</dt>
                  <dd>{peer.card.description}</dd>
                </>
              ) : null}
            </dl>
            <details className="card-json">
              <summary className="linkbtn">Agent Card JSON</summary>
              <JsonView value={peer.card} label={`${peer.slug} Agent Card`} maxHeight="12rem" />
            </details>
            <p className="detail-acts">
              <CopyButton value={peer.generatedToolName} label="Copy tool name" />
              <button
                type="button"
                onClick={() => void remove()}
                disabled={removing}
                data-agent-confirm=""
                className="linkbtn danger"
              >
                {removing ? "Removing" : confirming ? `Confirm removing ${peer.card.name || peer.name}` : "Remove peer"}
              </button>
            </p>
            {error ? (
              <p role="alert" className="hint err">
                {error}
              </p>
            ) : null}
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </li>
  );
}
