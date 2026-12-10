import { mockModel } from "eve/evals";
import { analystResponder, hubResponder, verifierResponder } from "./responders";

const RESPONDERS = { hub: hubResponder, analyst: analystResponder, verifier: verifierResponder } as const;

/** The offline demo model for one agent: an eve `mockModel` driven by its scripted responder. */
export function demoModel(agent: keyof typeof RESPONDERS) {
  return mockModel({ provider: "bridge-eve-demo", modelId: `${agent}-offline-script`, respond: RESPONDERS[agent] });
}
