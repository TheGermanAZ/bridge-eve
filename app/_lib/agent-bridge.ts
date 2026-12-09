"use client";

import { createAgent, registerTools, type AgentAction } from "@ui-sdk/react/agent";

export type AgentBridge = ReturnType<typeof createAgent>;

declare global {
  interface Window {
    /** The studio's ui-sdk agent bridge, for driving the page from the console or a test. */
    __bridgeEveAgent?: AgentBridge;
  }
}

/**
 * Steps on controls marked `data-agent-confirm` always need a person; everything else (the
 * protocol filter, connect tabs, peer cards) is fair game for an agent operating the page.
 */
const allow = (step: AgentAction) => !step.confirm;

let bridge: AgentBridge | null = null;

/**
 * One bridge per page. `createAgent` has no `destroy`, so a module singleton keeps React Strict
 * Mode's double effects (and Fast Refresh) from registering the page's components twice.
 */
export function getAgentBridge(): AgentBridge {
  bridge ??= createAgent({ allow });
  return bridge;
}

/** Creates the bridge and offers it to the browser's agent over WebMCP when supported. */
export function mountAgentBridge(): () => void {
  const agent = getAgentBridge();
  window.__bridgeEveAgent = agent;
  // A no-op in browsers without `document.modelContext`.
  return registerTools(agent, { allow });
}
