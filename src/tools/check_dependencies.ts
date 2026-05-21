/**
 * DockMCP — check_dependencies Tool
 * ====================================
 * MCP tool that reports which preparation backends are available.
 * Useful for the LLM to know what it can do before attempting prep.
 *
 * Usage by LLM:
 *   check_dependencies()
 */

import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  detectDependencies,
  clearDependencyCache,
  INSTALL_INSTRUCTIONS,
} from "../services/dependencies.js";
import { WORKSPACE_DIR } from "../constants.js";

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const inputSchema = z.object({
  refresh: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      "Force re-detection of available tools. " +
      "Use after installing a new tool to refresh the cache."
    ),
});

// ---------------------------------------------------------------------------
// Register
// ---------------------------------------------------------------------------

export function registerCheckDependenciesTool(server: McpServer): void {
  server.registerTool(
    "check_dependencies",
    {
      title: "Check Available Docking Tools",
      description:
        "Check which molecular preparation tools are installed and available on this system. " +
        "Reports the status of Meeko, ADFR Suite, and Open Babel. " +
        "Run this BEFORE attempting prepare_receptor or prepare_ligand to know what's available. " +
        "If no tools are found, provides installation instructions.",
      inputSchema,
    },
    async ({ refresh }) => {
      if (refresh) clearDependencyCache();

      const deps = await detectDependencies(refresh);

      let responseText =
        `🔍 DEPENDENCY CHECK\n\n` +
        deps.report +
        `\n\n📁 Workspace: ${WORKSPACE_DIR}\n`;

      if (deps.available.length === 0) {
        responseText +=
          `\n📋 INSTALLATION INSTRUCTIONS:\n\n` +
          Object.entries(INSTALL_INSTRUCTIONS)
            .map(([name, instructions]) => `### ${name.toUpperCase()}\n${instructions}`)
            .join("\n\n");
      }

      return {
        content: [{ type: "text" as const, text: responseText }],
      };
    }
  );
}
