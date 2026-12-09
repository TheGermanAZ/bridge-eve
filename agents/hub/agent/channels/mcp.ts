import { localDev, vercelOidc } from "eve/channels/auth";
import { mcpChannel } from "eve/channels/mcp";

/**
 * Publishes the hub as a Streamable HTTP MCP server at `/eve/v1/mcp` (`/eve/hub/v1/mcp` under
 * the workspace mount). MCP clients such as Claude Code hand the hub long-running work with
 * `agent_start`, then follow it with `agent_get`, `agent_update`, and `agent_cancel`.
 */
export default mcpChannel({
  auth: [vercelOidc(), localDev()],
  agent: true,
});
