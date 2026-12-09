import { a2aChannel } from "eve/channels/a2a";
import { localDev, vercelOidc } from "eve/channels/auth";

/**
 * Publishes the hub as an A2A v1.0 server: the Agent Card at `/.well-known/agent-card.json` and
 * JSON-RPC at `/eve/v1/a2a` (`/eve/hub/v1/a2a` under the workspace mount). Each A2A context is a
 * durable hub session owned by the caller that started it.
 */
export default a2aChannel({
  auth: [vercelOidc(), localDev()],
  card: {
    name: "bridge-eve federation hub",
    description:
      "Coordinates an agent mesh: delegates quantitative work to an analyst, policy checks to a verifier, and approved tasks to registered external A2A peers.",
    version: "0.1.0",
    skills: [
      {
        id: "federated-delegation",
        name: "Federated delegation",
        description:
          "Route a task to the right specialist or external A2A peer and return the combined answer with the hops taken.",
        tags: ["routing", "a2a", "orchestration"],
        examples: ["Forecast next quarter's churn from these numbers and check it is safe to share."],
      },
      {
        id: "governed-external-delegation",
        name: "Governed external delegation",
        description:
          "Delegate to an external A2A peer only after a person approves the hand-off.",
        tags: ["governance", "human-in-the-loop"],
      },
      {
        id: "mesh-explainer",
        name: "Mesh explainer",
        description: "Describe the registered peers, their skills, and recent protocol traffic.",
        tags: ["topology", "observability"],
      },
    ],
  },
  // The default shows the error's first line; keep it, but never leak HTML or long internals.
  failureText: (failure) =>
    `The hub could not finish this task (${failure.code}).${failure.id ? ` Support id: ${failure.id}.` : ""}`,
});
