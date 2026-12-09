import { defineAgent } from "eve";

export default defineAgent({
  description:
    "Policy and compliance verifier: audits a proposed action (data sharing, external delegation, spend) and returns a structured verdict of allow, review, or deny with a risk score and findings.",
  model: "openai/gpt-6-luna",
});
