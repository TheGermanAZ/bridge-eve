import { defineAgent } from "eve";
import { auto } from "eve/models";
import { directModel } from "../../../lib/models";

const description =
  "Federation hub: routes work across web, MCP, ACP, and A2A callers, the analyst and verifier workspace specialists, and registered external A2A peers.";

// AI Gateway by default; Anthropic directly with only ANTHROPIC_API_KEY; the scripted offline
// model under `BRIDGE_MOCK_MODEL=1` (`pnpm demo`). See lib/models.ts.
const direct = directModel("hub");

export default direct !== undefined
  ? defineAgent({ description, model: direct })
  : defineAgent({
      description,
      // Jev picks the turn's model from the conversation so far. Routine routing stays on the fast
      // model; multi-hop federation plans go to the stronger one. Gateway IDs use dotted versions.
      model: auto({
        model: "typesafe-ai/jev",
        fallback: "anthropic/claude-sonnet-5.5",
        options: {
          "openai/gpt-6-luna":
            "Routine turns: listing peers, explaining the mesh, one direct delegation, status questions.",
          "anthropic/claude-opus-5.5":
            "Multi-step federation: planning across several peers, combining analyst and verifier results, Code Mode programs, governed external delegation.",
        },
      }),
    });
