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
      "Run a parallel analysis and compliance audit of our open EUR receivables: Lyon 420,000, Milan 310,000, Porto 285,000, and Ghent 235,000, with 8.2% annual EUR volatility. In one Code Mode program, have the analyst compute the total exposure, the 1-month VaR at 95%, and the largest deal's share, and at the same time ask the verifier to audit reporting these aggregate figures in an internal risk review that stays inside the workspace. Then reconcile the two answers into one report and list the hops.",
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
      "Get an FX hedge quote from a registered external A2A peer for our open EUR receivables due in 3 months: Lyon 420,000, Milan 310,000, Porto 285,000, and Ghent 235,000. Have the analyst total the exposure while the verifier checks sharing only that aggregate figure (no deal or customer names) across the trust boundary. Then send the aggregate through governed_federation, so I approve with ctx.ask before anything leaves the workspace, and tell me which peer, which tool, and whether my identity was forwarded.",
  },
];

export const GOVERNED_PROMPT = CHAT_PRESETS.find((preset) => preset.id === "governed")!.prompt;
