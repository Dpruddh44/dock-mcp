/**
 * DockMCP — prepare_ligand Tool
 * ================================
 * MCP tool that converts an SDF/MOL2/PDB ligand file to PDBQT format
 * for molecular docking.
 *
 * Usage by LLM:
 *   prepare_ligand({ ligand_file: "C:/Users/.../.dockmcp/workspace/ligands/celecoxib.sdf" })
 *   prepare_ligand({ ligand_file: "...", pH: 7.4 })
 */

import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { prepareLigand } from "../services/preparation.js";
import { detectDependencies } from "../services/dependencies.js";
import { DockMCPError } from "../types.js";
import { formatBytes, logError } from "../utils.js";
import { readFile } from "node:fs/promises";

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const inputSchema = z.object({
  ligand_file: z
    .string()
    .describe(
      "Absolute path to the ligand file (SDF, MOL2, or PDB format). " +
      "This is typically the file returned by fetch_ligand " +
      '(e.g., "C:/Users/.../.dockmcp/workspace/ligands/celecoxib.sdf").'
    ),
  pH: z
    .number()
    .optional()
    .default(7.4)
    .describe(
      "pH for protonation state assignment. Default: 7.4 (physiological pH). " +
      "Common alternatives: 5.0 (acidic endosome), 6.5 (tumor microenvironment). " +
      "This affects which atoms get protonated/deprotonated, " +
      "which can significantly affect docking results for ionizable molecules."
    ),
  preferred_backend: z
    .enum(["meeko", "adfr", "obabel"])
    .optional()
    .describe(
      'Force a specific preparation backend. Auto-detected if not set. ' +
      'Priority: meeko > adfr > obabel.'
    ),
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Analyze an SDF file for basic properties */
function analyzeSdf(content: string): {
  atomCount: number;
  bondCount: number;
  has3D: boolean;
  moleculeName: string;
} {
  const lines = content.split("\n");
  const moleculeName = lines[0]?.trim() ?? "Unknown";

  // Counts line is line 4 (0-indexed: 3) in V2000 MOL format
  let atomCount = 0;
  let bondCount = 0;
  let has3D = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // V2000 counts line: "  N  M  ..."
    if (line.includes("V2000") || line.includes("V3000")) {
      const parts = line.trim().split(/\s+/);
      atomCount = parseInt(parts[0], 10) || 0;
      bondCount = parseInt(parts[1], 10) || 0;
    }
    // Check for non-zero Z coordinates (indicates 3D)
    if (i > 3 && i < 3 + atomCount + 1) {
      const parts = line.trim().split(/\s+/);
      if (parts.length >= 4) {
        const z = parseFloat(parts[2]);
        if (!isNaN(z) && Math.abs(z) > 0.001) {
          has3D = true;
        }
      }
    }
  }

  return { atomCount, bondCount, has3D, moleculeName };
}

// ---------------------------------------------------------------------------
// Register
// ---------------------------------------------------------------------------

export function registerPrepareLigandTool(server: McpServer): void {
  server.registerTool(
    "prepare_ligand",
    {
      title: "Prepare Ligand for Docking",
      description:
        "Convert a ligand file (SDF, MOL2, or PDB) to PDBQT format for molecular docking. " +
        "Adds Gasteiger partial charges, assigns AutoDock atom types, and builds the torsion tree " +
        "(which defines rotatable bonds for flexible docking).\n\n" +
        "Uses Meeko, ADFR Suite, or Open Babel (auto-detected in that priority order).\n\n" +
        "IMPORTANT CHEMISTRY CONTEXT:\n" +
        "• The ligand MUST have 3D coordinates for docking. If your SDF is 2D, " +
        "the tool will attempt to generate 3D coords (works best with Open Babel).\n" +
        "• Protonation state (pH) affects binding — use physiological pH (7.4) unless " +
        "you have reason to use a different value.\n" +
        "• More rotatable bonds = more conformational search = slower docking but " +
        "potentially better poses. Vina handles up to ~32 rotatable bonds.\n" +
        "• Gasteiger charges are an approximation — for high-accuracy work, " +
        "consider quantum mechanical charge calculations.",
      inputSchema,
    },
    async ({ ligand_file, pH, preferred_backend }) => {
      try {
        // Pre-flight: check dependencies
        const deps = await detectDependencies();

        if (!deps.preferred) {
          return {
            content: [{
              type: "text" as const,
              text:
                `❌ No preparation backend found on this system.\n\n` +
                deps.report,
            }],
            isError: true,
          };
        }

        // Analyze input file
        let analysisBlock = "";
        try {
          const content = await readFile(ligand_file, "utf-8");
          if (ligand_file.endsWith(".sdf")) {
            const analysis = analyzeSdf(content);
            analysisBlock =
              `\n📊 INPUT ANALYSIS:\n` +
              `  Molecule: ${analysis.moleculeName}\n` +
              `  Atoms: ${analysis.atomCount}\n` +
              `  Bonds: ${analysis.bondCount}\n` +
              `  Has 3D coordinates: ${analysis.has3D ? "Yes ✅" : "No ⚠️  (will attempt generation)"}\n`;

            if (!analysis.has3D) {
              analysisBlock +=
                `  ⚠️  2D input detected. 3D coordinate generation will be attempted, ` +
                `but the resulting conformer may not be optimal. Consider re-fetching ` +
                `from PubChem with use_3d=true.\n`;
            }
          }
        } catch {
          // Non-critical — continue with preparation
        }

        // Run preparation
        const prepResult = await prepareLigand({
          inputPath: ligand_file,
          pH,
          preferredBackend: preferred_backend,
        });

        // Count rotatable bonds from PDBQT output
        let rotatableBonds = 0;
        try {
          const pdbqtContent = await readFile(prepResult.outputPath, "utf-8");
          rotatableBonds = (pdbqtContent.match(/^BRANCH/gm) || []).length;
        } catch { /* non-critical */ }

        const responseText =
          `✅ Ligand prepared successfully!\n\n` +
          `📁 FILE:\n` +
          `  Input:  ${ligand_file}\n` +
          `  Output: ${prepResult.outputPath}\n` +
          `  Size:   ${formatBytes(prepResult.outputSizeBytes)}\n` +
          `  Backend: ${prepResult.backend.toUpperCase()}\n` +
          analysisBlock +
          `\n🔧 PREPARATION DETAILS:\n` +
          `  pH:              ${pH}\n` +
          `  Rotatable bonds: ${rotatableBonds}\n` +
          `  Charge method:   Gasteiger\n` +
          `  Command:         ${prepResult.command}\n` +
          (rotatableBonds > 20
            ? `\n  ⚠️  High number of rotatable bonds (${rotatableBonds}). ` +
              `Docking may be slow. Vina can handle up to ~32 rotatable bonds.\n`
            : "") +
          (prepResult.warnings.length > 0
            ? `\n⚠️  WARNINGS:\n` +
              prepResult.warnings.map((w) => `  • ${w}`).join("\n") +
              "\n"
            : "") +
          `\n💡 NEXT STEPS:\n` +
          `  • Ensure you have also prepared the receptor with prepare_receptor\n` +
          `  • Then run molecular docking with the dock tool (M3)\n` +
          `  • PDBQT file: ${prepResult.outputPath}`;

        return {
          content: [{ type: "text" as const, text: responseText }],
        };
      } catch (err) {
        const message =
          err instanceof DockMCPError
            ? `❌ ${err.message}${err.details ? `\n\n${err.details}` : ""}`
            : `❌ Unexpected error during ligand preparation: ${err instanceof Error ? err.message : String(err)}`;

        logError("prepare_ligand failed", err);

        return {
          content: [{ type: "text" as const, text: message }],
          isError: true,
        };
      }
    }
  );
}
