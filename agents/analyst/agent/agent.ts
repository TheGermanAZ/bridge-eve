import { defineAgent } from "eve";
import { demoModeEnabled } from "../../../lib/demo/mode";
import { demoModel } from "../../../lib/demo/models";

export default defineAgent({
  description:
    "Quantitative analyst: computes, models, and summarizes data with sandboxed Python or JavaScript, and shows its working. Send it the full problem and every number it needs.",
  // `BRIDGE_MOCK_MODEL=1` (`pnpm demo`) swaps in a scripted offline model; see lib/demo/.
  model: demoModeEnabled() ? demoModel("analyst") : "anthropic/claude-sonnet-5.5",
});
