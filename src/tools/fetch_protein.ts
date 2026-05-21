/**
 * DockMCP — fetch_protein Tool
 * ==============================
 * MCP tool that downloads a protein structure from RCSB PDB.
 *
 * Usage by LLM:
 *   fetch_protein({ pdb_id: "1CX2" })
 *   fetch_protein({ pdb_id: "6LU7", include_metadata: true })
 */

import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { readFile } from "node:fs/promises";
import {
  fetchProteinStructure,
  fetchProteinMetadata,
  analyzePdbContent,
} from "../services/protein.js";
import { DockMCPError } from "../types.js";
import { formatBytes, logError } from "../utils.js";

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const inputSchema = z.object({
  pdb_id: z
    .string()
    .describe(
      'The 4-character PDB identifier for the protein structure. ' +
      'Examples: "1CX2" (COX-2), "6LU7" (SARS-CoV-2 main protease), "4HHB" (hemoglobin). ' +
      'Find IDs at https://www.rcsb.org'
    ),
  include_metadata: z
    .boolean()
    .optional()
    .default(true)
    .describe(
      "If true (default), also fetch metadata like resolution, experimental method, and title. " +
      "Set to false if you only need the file downloaded quickly."
    ),
});

// ---------------------------------------------------------------------------
// Register
// ---------------------------------------------------------------------------

export function registerFetchProteinTool(server: McpServer): void {
  server.registerTool(
    "fetch_protein",
    {
      title: "Fetch Protein Structure",
      description:
        "Download a protein structure (PDB file) from the RCSB Protein Data Bank. " +
        "Returns the local file path and a structural summary including atom count, chain IDs, " +
        "and whether ligands/water molecules are present. " +
        "The PDB file can then be used for receptor preparation and docking.\n\n" +
        "IMPORTANT CHEMISTRY CONTEXT:\n" +
        "• PDB files from RCSB often contain water molecules (HOH), ions, and co-crystallized ligands.\n" +
        "• For docking, you'll typically need to remove waters and select the correct chain.\n" +
        "• Resolution < 2.5 Å is generally preferred for docking studies.\n" +
        "• X-ray crystallography structures are most common; cryo-EM structures may have lower resolution.",
      inputSchema,
    },
    async ({ pdb_id, include_metadata }) => {
      try {
        // Download the PDB file
        const fetchResult = await fetchProteinStructure(pdb_id);

        // Analyze the PDB content
        const content = await readFile(fetchResult.filePath, "utf-8");
        const analysis = analyzePdbContent(content);

        // Optionally fetch metadata
        let metadataBlock = "";
        if (include_metadata) {
          const meta = await fetchProteinMetadata(pdb_id);
          metadataBlock =
            `\n📋 METADATA:\n` +
            `  Title: ${meta.title}\n` +
            `  Method: ${meta.experimentalMethod}\n` +
            `  Resolution: ${meta.resolution ? `${meta.resolution} Å` : "N/A"}\n` +
            `  Release Date: ${meta.releaseDate}\n`;

          // Add resolution warning for docking
          if (meta.resolution && meta.resolution > 3.0) {
            metadataBlock +=
              `\n  ⚠️  WARNING: Resolution is ${meta.resolution} Å (>3.0 Å). ` +
              `This structure may not be ideal for docking — results may be less reliable. ` +
              `Consider using a higher-resolution structure if available.\n`;
          }
        }

        // Build the response
        const chainList = analysis.chainIds.join(", ") || "none found";
        const hetResidues = [...analysis.residueTypes]
          .filter((r) => r !== "HOH" && r !== "WAT")
          .join(", ");

        const responseText =
          `✅ Successfully downloaded protein ${pdb_id.toUpperCase()}\n\n` +
          `📁 FILE: ${fetchResult.filePath}\n` +
          `   Size: ${formatBytes(fetchResult.sizeBytes)}\n` +
          `   Source: ${fetchResult.sourceUrl}\n` +
          metadataBlock +
          `\n🔬 STRUCTURAL ANALYSIS:\n` +
          `  ATOM records: ${analysis.atomCount.toLocaleString()}\n` +
          `  HETATM records: ${analysis.hetatmCount.toLocaleString()}\n` +
          `  Chains: ${chainList}\n` +
          `  Contains water: ${analysis.hasWater ? "Yes" : "No"}\n` +
          `  Contains ligands: ${analysis.hasLigands ? `Yes (${hetResidues})` : "No"}\n` +
          `\n💡 NEXT STEPS:\n` +
          `  • To prepare this protein for docking, use the prepare_receptor tool\n` +
          `  • If multiple chains exist, specify which chain to use\n` +
          `  • Water molecules ${analysis.hasWater ? "WILL need to be removed" : "are not present"} before docking`;

        return {
          content: [{ type: "text" as const, text: responseText }],
        };
      } catch (err) {
        const message =
          err instanceof DockMCPError
            ? `❌ ${err.message}${err.details ? `\n\n${err.details}` : ""}`
            : `❌ Unexpected error fetching protein: ${err instanceof Error ? err.message : String(err)}`;

        logError("fetch_protein failed", err);

        return {
          content: [{ type: "text" as const, text: message }],
          isError: true,
        };
      }
    }
  );
}
