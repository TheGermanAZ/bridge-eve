/**
 * The hub chat's quick prompts. Pure data, shared by the chat, the mesh's "Run a governed
 * delegation" link, and the tests that check the offline demo model plans each one.
 */
export const CHAT_PRESETS: readonly { id: string; label: string; prompt: string; hint: string }[] = [
  {
    id: "parallel",
    label: "Run parallel analysis and compliance audit",
    hint: "analyst and verifier",
    prompt:
      "Run a parallel analysis and compliance audit: delegate the data analysis to the analyst over A2A (Code Mode) and, at the same time, ask the verifier over A2A to audit the result for compliance. Forward my principal on both hops, then reconcile the two answers into one report with the envelope ids you used.",
  },
  {
    id: "discover",
    label: "Discover registered A2A capabilities",
    hint: "reads Agent Cards",
    prompt:
      "Discover every registered A2A peer in the mesh. For each one, read its Agent Card and list its generated a2a_<slug> tool, its skills, and whether it is reachable right now.",
  },
  {
    id: "governed",
    label: "Governed cross-boundary delegation",
    hint: "asks via ctx.ask",
    prompt:
      "Delegate a task across the trust boundary to an external A2A peer. Before any data leaves the workspace, ask me for approval with ctx.ask, showing exactly which peer, which tool, and which principal will be forwarded.",
  },
];

export const GOVERNED_PROMPT = CHAT_PRESETS.find((preset) => preset.id === "governed")!.prompt;
