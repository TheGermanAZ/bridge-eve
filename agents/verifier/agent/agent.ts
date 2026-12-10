import { defineAgent } from "eve";
import { directModel } from "../../../lib/models";

export default defineAgent({
  description:
    "Policy and compliance verifier: audits a proposed action (data sharing, external delegation, spend) and returns a structured verdict of allow, review, or deny with a risk score and findings.",
  // AI Gateway by default; Anthropic directly with only ANTHROPIC_API_KEY; the scripted offline
  // model under `BRIDGE_MOCK_MODEL=1` (`pnpm demo`). See lib/models.ts.
  model: directModel("verifier") ?? "openai/gpt-6-luna",
});
