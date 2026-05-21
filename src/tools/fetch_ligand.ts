/**
 * DockMCP — fetch_ligand Tool
 * =============================
 * MCP tool that downloads a ligand structure from PubChem.
 *
 * Usage by LLM:
 *   fetch_ligand({ identifier: "celecoxib" })
 *   fetch_ligand({ identifier: "CC(=O)OC1=CC=CC=C1C(O)=O" })   // aspirin SMILES
 *   fetch_ligand({ identifier: "2244" })                          // aspirin CID
 *   fetch_ligand({ identifier: "ibuprofen", use_3d: true })
 */

import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  fetchLigandStructure,
  fetchLigandProperties,
} from "../services/ligand.js";
import { DockMCPError } from "../types.js";
import { formatBytes, logError } from "../utils.js";

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const inputSchema = z.object({
  identifier: z
    .string()
    .describe(
      "The ligand identifier. Can be one of:\n" +
      '• Compound name (e.g., "celecoxib", "ibuprofen", "aspirin")\n' +
      '• SMILES string (e.g., "CC(=O)OC1=CC=CC=C1C(O)=O" for aspirin)\n' +
      '• PubChem CID number (e.g., "2244" for aspirin)\n\n' +
      "The identifier type is auto-detected. Use compound names when possible for clarity."
    ),
  use_3d: z
    .boolean()
    .optional()
    .default(true)
    .describe(
      "If true (default), fetch the 3D conformer from PubChem. " +
      "3D coordinates are REQUIRED for molecular docking. " +
      "Set to false only if you need the 2D structure for visualization."
    ),
  include_properties: z
    .boolean()
    .optional()
    .default(true)
    .describe(
      "If true (default), also fetch molecular properties like formula, weight, and SMILES."
    ),
});

// ---------------------------------------------------------------------------
// Register
// ---------------------------------------------------------------------------

export function registerFetchLigandTool(server: McpServer): void {
  server.registerTool(
    "fetch_ligand",
    {
      title: "Fetch Ligand Structure",
      description:
        "Download a small molecule / ligand structure (SDF file) from PubChem. " +
        "Accepts compound names, SMILES strings, or PubChem CID numbers. " +
        "Returns the local file path and molecular properties.\n\n" +
        "IMPORTANT CHEMISTRY CONTEXT:\n" +
        "• SDF files contain 2D or 3D coordinates — 3D is required for docking.\n" +
        "• PubChem's 3D conformers are computationally generated and may not be the bioactive conformation.\n" +
        "• For docking, the ligand will need to be converted to PDBQT format (prepare_ligand tool).\n" +
        "• Molecular weight > 500 Da may indicate poor drug-likeness (Lipinski's Rule of 5).\n" +
        "• Some very large or complex molecules may not have 3D conformers available in PubChem.",
      inputSchema,
    },
    async ({ identifier, use_3d, include_properties }) => {
      try {
        // Download the SDF file
        const fetchResult = await fetchLigandStructure(identifier, use_3d);

        // Fetch molecular properties if requested
        let propertiesBlock = "";
        if (include_properties) {
          const props = await fetchLigandProperties(identifier);
          propertiesBlock =
            `\n🧪 MOLECULAR PROPERTIES:\n` +
            `  Name: ${props.name}\n` +
            `  Formula: ${props.molecularFormula ?? "N/A"}\n` +
            `  Weight: ${props.molecularWeight ? `${props.molecularWeight} Da` : "N/A"}\n` +
            `  SMILES: ${props.canonicalSmiles ?? "N/A"}\n`;

          // Drug-likeness warnings
          if (props.molecularWeight && props.molecularWeight > 500) {
            propertiesBlock +=
              `\n  ⚠️  MW > 500 Da — this compound may have poor oral bioavailability ` +
              `per Lipinski's Rule of Five.\n`;
          }
          if (props.molecularWeight && props.molecularWeight < 100) {
            propertiesBlock +=
              `\n  ⚠️  MW < 100 Da — this is a very small molecule. Docking results ` +
              `may be unreliable due to weak/nonspecific binding.\n`;
          }
        }

        const responseText =
          `✅ Successfully downloaded ligand "${identifier}"\n\n` +
          `📁 FILE: ${fetchResult.filePath}\n` +
          `   Size: ${formatBytes(fetchResult.sizeBytes)}\n` +
          `   Source: ${fetchResult.sourceUrl}\n` +
          `   Identifier type: ${fetchResult.identifierType}\n` +
          `   Coordinates: ${use_3d ? "3D" : "2D"}\n` +
          propertiesBlock +
          `\n💡 NEXT STEPS:\n` +
          `  • To prepare this ligand for docking, use the prepare_ligand tool\n` +
          `  • The SDF will be converted to PDBQT format with proper charges and torsion angles\n` +
          `  • Ensure you have also fetched and prepared a receptor protein`;

        return {
          content: [{ type: "text" as const, text: responseText }],
        };
      } catch (err) {
        const message =
          err instanceof DockMCPError
            ? `❌ ${err.message}${err.details ? `\n\n${err.details}` : ""}`
            : `❌ Unexpected error fetching ligand: ${err instanceof Error ? err.message : String(err)}`;

        logError("fetch_ligand failed", err);

        return {
          content: [{ type: "text" as const, text: message }],
          isError: true,
        };
      }
    }
  );
}
