import { defineAgent } from "eve";
import { demoModeEnabled } from "../../../lib/demo/mode";
import { demoModel } from "../../../lib/demo/models";

export default defineAgent({
  description:
    "Policy and compliance verifier: audits a proposed action (data sharing, external delegation, spend) and returns a structured verdict of allow, review, or deny with a risk score and findings.",
  // `BRIDGE_MOCK_MODEL=1` (`pnpm demo`) swaps in a scripted offline model; see lib/demo/.
  model: demoModeEnabled() ? demoModel("verifier") : "openai/gpt-6-luna",
});
