import { a2aChannel } from "eve/channels/a2a";
import { localDev, vercelOidc } from "eve/channels/auth";

/**
 * Publishes the verifier as an A2A v1.0 server (JSON-RPC at `/eve/verifier/v1/a2a`). The Agent
 * Card lists the agent's compiled skills, so `policy-audit` is advertised automatically.
 */
export default a2aChannel({
  auth: [vercelOidc(), localDev()],
  card: {
    name: "bridge-eve verifier",
    description:
      "Policy and compliance checks for proposed actions: returns allow, review, or deny with a risk score, findings, and required controls.",
    version: "0.1.0",
  },
});
