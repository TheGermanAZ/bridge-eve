import { defineAgent } from "eve";
import { directModel } from "../../../lib/models";

export default defineAgent({
  description:
    "Quantitative analyst: computes, models, and summarizes data with sandboxed Python or JavaScript, and shows its working. Send it the full problem and every number it needs.",
  // AI Gateway by default; Anthropic directly with only ANTHROPIC_API_KEY; the scripted offline
  // model under `BRIDGE_MOCK_MODEL=1` (`pnpm demo`). See lib/models.ts.
  model: directModel("analyst") ?? "anthropic/claude-sonnet-5.5",
});
