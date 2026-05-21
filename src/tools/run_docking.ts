/**
 * DockMCP — run_docking Tool
 * ============================
 * MCP tool that executes AutoDock Vina and parses the results.
 */

import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { runDocking } from "../services/docking.js";
import { detectDependencies } from "../services/dependencies.js";
import { DockMCPError } from "../types.js";
import { logError } from "../utils.js";

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const inputSchema = z.object({
  receptor: z
    .string()
    .describe(
      "Absolute path to the RECEPTOR PDBQT file. " +
      "Must be prepared with prepare_receptor first."
    ),
  ligand: z
    .string()
    .describe(
      "Absolute path to the LIGAND PDBQT file. " +
      "Must be prepared with prepare_ligand first."
    ),
  center: z
    .array(z.number())
    .length(3)
    .describe(
      "Grid box center coordinates [x, y, z]. " +
      "Use the coordinates of a known binding site or the center of the protein for blind docking."
    ),
  size: z
    .array(z.number())
    .length(3)
    .describe(
      "Grid box dimensions [x, y, z] in Angstroms. " +
      "For focused docking (known site): use ~20-25 Å in each dimension. " +
      "For blind docking (whole protein): use large enough dimensions to cover the surface (e.g., 60-80 Å)."
    ),
  exhaustiveness: z
    .number()
    .optional()
    .default(8)
    .describe(
      "Search exhaustiveness (default: 8). " +
      "Higher values = more thorough search but longer compute time. " +
      "Use 8 for standard docking, up to 32 for difficult blind docking."
    ),
  num_modes: z
    .number()
    .optional()
    .default(9)
    .describe("Maximum number of binding poses to generate (default: 9)."),
});

// ---------------------------------------------------------------------------
// Register
// ---------------------------------------------------------------------------

export function registerRunDockingTool(server: McpServer): void {
  server.registerTool(
    "run_docking",
    {
      title: "Run Molecular Docking (AutoDock Vina)",
      description:
        "Execute AutoDock Vina to predict how a ligand binds to a receptor. " +
        "Calculates binding affinity (kcal/mol) and generates 3D binding poses.\n\n" +
        "IMPORTANT RULES:\n" +
        "• Inputs MUST be .pdbqt files (run prepare_receptor and prepare_ligand first).\n" +
        "• Docking can take 1-5 minutes depending on box size and exhaustiveness.\n" +
        "• Negative scores are better (more stable binding). < -8.0 is generally considered good.\n" +
        "• The best pose (mode 1) is automatically extracted. Lower RMSD to mode 1 indicates high convergence.",
      inputSchema,
    },
    async (args) => {
      try {
        const deps = await detectDependencies();
        
        if (!deps.vinaCmd) {
          return {
            content: [{
              type: "text" as const,
              text:
                `❌ AutoDock Vina is not installed or not in PATH.\n\n` +
                `Please install AutoDock Vina to run molecular docking.\n` +
                `Download from: https://vina.scripps.edu/downloads/`
            }],
            isError: true,
          };
        }

        const result = await runDocking({
          receptor: args.receptor,
          ligand: args.ligand,
          center: args.center as [number, number, number],
          size: args.size as [number, number, number],
          exhaustiveness: args.exhaustiveness,
          numModes: args.num_modes,
        });

        if (result.poses.length === 0) {
          return {
            content: [{
              type: "text" as const,
              text:
                `⚠️ Vina completed successfully but no poses were found in the output.\n` +
                `Command: ${result.command}\n` +
                `Check the Vina log file: ${result.logPath}`
            }],
            isError: true,
          };
        }

        // Format nice output
        let responseText = 
          `✅ DOCKING COMPLETE\n\n` +
          `  Execution time: ${result.executionTimeSec.toFixed(1)}s\n` +
          `  Output PDBQT: ${result.outputPath}\n` +
          `  Vina log: ${result.logPath}\n\n` +
          `📊 RESULTS (Top ${result.poses.length} poses):\n\n` +
          `Mode | Affinity (kcal/mol) | RMSD l.b. | RMSD u.b.\n` +
          `-----|---------------------|-----------|----------\n`;

        for (const pose of result.poses) {
          responseText += 
            `${pose.mode.toString().padStart(4)} | ` +
            `${pose.affinity.toFixed(2).padStart(19)} | ` +
            `${pose.rmsdLb.toFixed(3).padStart(9)} | ` +
            `${pose.rmsdUb.toFixed(3).padStart(9)}\n`;
        }
        
        const bestScore = result.poses[0].affinity;
        
        responseText += `\n💡 INTERPRETATION:\n`;
        
        if (bestScore <= -10.0) {
          responseText += `  • Excellent binding affinity (${bestScore.toFixed(2)} kcal/mol). This is a very strong predicted binder.\n`;
        } else if (bestScore <= -8.0) {
          responseText += `  • Good binding affinity (${bestScore.toFixed(2)} kcal/mol). This is a promising hit.\n`;
        } else if (bestScore <= -6.0) {
          responseText += `  • Moderate binding affinity (${bestScore.toFixed(2)} kcal/mol). \n`;
        } else {
          responseText += `  • Weak binding affinity (${bestScore.toFixed(2)} kcal/mol). This ligand may not bind effectively.\n`;
        }

        responseText += `  • The full atomic coordinates of all poses are saved in: ${result.outputPath}\n`;

        return {
          content: [{ type: "text" as const, text: responseText }],
        };
      } catch (err) {
        const message =
          err instanceof DockMCPError
            ? `❌ ${err.message}${err.details ? `\n\n${err.details}` : ""}`
            : `❌ Unexpected error during docking: ${err instanceof Error ? err.message : String(err)}`;

        logError("run_docking failed", err);

        return {
          content: [{ type: "text" as const, text: message }],
          isError: true,
        };
      }
    }
  );
}
