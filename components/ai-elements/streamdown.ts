import { code } from "@streamdown/code";
import { mermaid } from "@streamdown/mermaid";
import type { PluginConfig } from "streamdown";

/** One plugin set for every Streamdown surface (no CJK or math: the hub writes neither). */
export const streamdownPlugins: PluginConfig = { code, mermaid };
