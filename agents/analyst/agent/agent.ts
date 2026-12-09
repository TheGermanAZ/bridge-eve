import { defineAgent } from "eve";

export default defineAgent({
  description:
    "Quantitative analyst: computes, models, and summarizes data with sandboxed Python or JavaScript, and shows its working. Send it the full problem and every number it needs.",
  model: "anthropic/claude-sonnet-5.5",
});
