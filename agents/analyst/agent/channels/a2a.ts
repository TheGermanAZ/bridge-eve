import { a2aChannel } from "eve/channels/a2a";
import { localDev, vercelOidc } from "eve/channels/auth";

/**
 * Publishes the analyst as an A2A v1.0 server (JSON-RPC at `/eve/analyst/v1/a2a`). The Agent
 * Card lists the agent's compiled skills, so `quant-analysis` is advertised automatically.
 */
export default a2aChannel({
  auth: [vercelOidc(), localDev()],
  card: {
    name: "bridge-eve analyst",
    description:
      "Quantitative analysis with sandboxed Python and JavaScript: forecasts, growth rates, distributions, and comparisons, with the script that produced them.",
    version: "0.1.0",
  },
});
