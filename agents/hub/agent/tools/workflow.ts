import { workflow } from "eve/tools/workflow";

/**
 * Code Mode: the model writes one JavaScript program that can call every hub tool
 * (`tools.a2a_<peer>`, `tools.governed_federation`, …), `search()` the catalog, and open
 * subagents with `ctx.agent("analyst" | "verifier")`. Fan-out and filtering happen in the
 * program, so intermediate results never re-enter the model's context.
 */
export default workflow({
  mode: "execute",
  tools: true,
  maxSubagents: 8,
});
