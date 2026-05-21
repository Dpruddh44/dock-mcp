/**
 * DockMCP — prepare_receptor Tool
 * =================================
 * MCP tool that cleans a PDB file and converts it to PDBQT format
 * for use as a docking receptor.
 *
 * This is the tool the user warned is "the hardest part" — PDB files
 * from RCSB are messy. This tool handles all the cleaning first,
 * then calls the appropriate external tool for PDBQT conversion.
 *
 * Usage by LLM:
 *   prepare_receptor({ pdb_file: "C:/Users/.../.dockmcp/workspace/proteins/1CX2.pdb" })
 *   prepare_receptor({ pdb_file: "...", chains: ["A"], remove_waters: true })
 */

import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { cleanPdbFile, type CleaningOptions } from "../services/pdb_cleaner.js";
import { prepareReceptor } from "../services/preparation.js";
import { detectDependencies } from "../services/dependencies.js";
import { DockMCPError } from "../types.js";
import { formatBytes, logError } from "../utils.js";

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const inputSchema = z.object({
  pdb_file: z
    .string()
    .describe(
      "Absolute path to the PDB file to prepare. " +
      "This is typically the file returned by fetch_protein " +
      '(e.g., "C:/Users/.../.dockmcp/workspace/proteins/1CX2.pdb").'
    ),
  chains: z
    .array(z.string())
    .optional()
    .default([])
    .describe(
      "Which chain(s) to keep. An empty array keeps all chains. " +
      'Example: ["A"] to keep only chain A, ["A", "B"] for a dimer. ' +
      "Check the fetch_protein output for available chain IDs."
    ),
  remove_waters: z
    .boolean()
    .optional()
    .default(true)
    .describe(
      "Remove water molecules (HOH/WAT). Default: true. " +
      "Set to false ONLY if you know specific water molecules are critical for binding " +
      "(rare — e.g., some serine protease active sites)."
    ),
  remove_het_atoms: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      "Remove ALL non-protein atoms (HETATM records: ligands, ions, cofactors). " +
      "Default: false (keeps ions and cofactors). " +
      "Common buffer artifacts (SO4, GOL, EDO, etc.) are ALWAYS removed automatically. " +
      "Set to true for a clean protein-only receptor."
    ),
  keep_het_residues: z
    .array(z.string())
    .optional()
    .default([])
    .describe(
      'Specific HETATM residue names to KEEP even when remove_het_atoms is true. ' +
      'Useful for keeping catalytic metal ions (e.g., ["ZN"]) or cofactors (["HEM", "FAD"]). ' +
      "Use the 3-letter residue code from the PDB file."
    ),
  altloc_handling: z
    .enum(["keep_A", "keep_B", "keep_highest_occ", "keep_all"])
    .optional()
    .default("keep_A")
    .describe(
      "How to handle alternate conformations in the crystal structure. " +
      '"keep_A" (default): keep conformation A. ' +
      '"keep_highest_occ": keep the one with highest occupancy. ' +
      '"keep_all": keep all (not recommended for docking).'
    ),
  add_hydrogens: z
    .boolean()
    .optional()
    .default(true)
    .describe("Add hydrogen atoms to the receptor. Default: true. Required for PDBQT."),
  repair_atoms: z
    .boolean()
    .optional()
    .default(true)
    .describe("Attempt to repair missing atoms. Default: true."),
  preferred_backend: z
    .enum(["meeko", "adfr", "obabel"])
    .optional()
    .describe(
      'Force a specific preparation backend. Auto-detected if not set. ' +
      'Priority: meeko > adfr > obabel.'
    ),
  skip_pdbqt_conversion: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      "If true, only clean the PDB file (remove waters, select chains, etc.) " +
      "without converting to PDBQT. Useful if you want to inspect the cleaned PDB first."
    ),
});

// ---------------------------------------------------------------------------
// Register
// ---------------------------------------------------------------------------

export function registerPrepareReceptorTool(server: McpServer): void {
  server.registerTool(
    "prepare_receptor",
    {
      title: "Prepare Receptor for Docking",
      description:
        "Clean a PDB file and convert it to PDBQT format for use as a docking receptor. " +
        "This tool performs TWO steps:\n" +
        "1. **PDB Cleaning** — removes waters, selects chains, resolves alternate conformations, " +
        "strips buffer artifacts, and detects issues (missing residues, non-standard residues, metals)\n" +
        "2. **PDBQT Conversion** — adds partial charges, assigns atom types, and merges nonpolar hydrogens " +
        "using Meeko, ADFR Suite, or Open Babel (auto-detected)\n\n" +
        "IMPORTANT NOTES:\n" +
        "• Always run fetch_protein FIRST to get the PDB file\n" +
        "• Common buffer artifacts (SO4, GOL, EDO, PEG, etc.) are removed automatically\n" +
        "• If the protein has multiple chains, select only the chain(s) relevant to your binding site\n" +
        "• Non-standard residues and missing loops will trigger warnings — pay attention to them\n" +
        "• Metal ions in the active site may be important — they are kept by default",
      inputSchema,
    },
    async (args) => {
      try {
        // Step 1: Clean the PDB
        const cleaningOptions: Partial<CleaningOptions> = {
          keepChains: args.chains,
          removeWaters: args.remove_waters,
          removeAllHetAtoms: args.remove_het_atoms,
          keepHetResidues: args.keep_het_residues,
          altlocHandling: args.altloc_handling,
        };

        const cleanReport = await cleanPdbFile(args.pdb_file, cleaningOptions);

        // Build cleaning summary
        let responseText =
          `🧹 PDB CLEANING COMPLETE\n\n` +
          `  Input: ${args.pdb_file}\n` +
          `  Output: ${cleanReport.outputPath}\n` +
          `  Atoms: ${cleanReport.originalAtomCount.toLocaleString()} → ${cleanReport.cleanedAtomCount.toLocaleString()}\n` +
          `  Waters removed: ${cleanReport.watersRemoved}\n` +
          `  HETATM removed: ${cleanReport.hetAtomsRemoved}\n` +
          `  Chains kept: ${cleanReport.chainsKept.join(", ") || "all"}\n` +
          (cleanReport.chainsRemoved.length > 0
            ? `  Chains removed: ${cleanReport.chainsRemoved.join(", ")}\n`
            : "") +
          `  Altlocs resolved: ${cleanReport.altlocsResolved}\n` +
          `  Size: ${formatBytes(cleanReport.outputSizeBytes)}\n`;

        // Add warnings
        if (cleanReport.warnings.length > 0) {
          responseText +=
            `\n⚠️  WARNINGS:\n` +
            cleanReport.warnings.map((w) => `  ${w}`).join("\n") +
            "\n";
        }

        if (cleanReport.metalIons.length > 0) {
          responseText += `\n🔩 Metal ions present: ${cleanReport.metalIons.join(", ")}\n`;
        }

        if (cleanReport.nonStandardResidues.length > 0) {
          responseText += `\n🧬 Non-standard residues: ${cleanReport.nonStandardResidues.join(", ")}\n`;
        }

        // Step 2: Convert to PDBQT (unless skipped)
        if (!args.skip_pdbqt_conversion) {
          const deps = await detectDependencies();

          if (!deps.preferred) {
            responseText +=
              `\n❌ PDBQT CONVERSION SKIPPED — no preparation backend found.\n\n` +
              deps.report +
              `\n\nThe cleaned PDB file is still available at: ${cleanReport.outputPath}`;
          } else {
            try {
              const prepResult = await prepareReceptor({
                inputPath: cleanReport.outputPath,
                addHydrogens: args.add_hydrogens,
                repairAtoms: args.repair_atoms,
                preferredBackend: args.preferred_backend,
              });

              responseText +=
                `\n🔧 PDBQT CONVERSION COMPLETE\n\n` +
                `  Backend: ${prepResult.backend.toUpperCase()}\n` +
                `  Output: ${prepResult.outputPath}\n` +
                `  Size: ${formatBytes(prepResult.outputSizeBytes)}\n` +
                `  Command: ${prepResult.command}\n`;

              if (prepResult.warnings.length > 0) {
                responseText +=
                  `\n  Tool warnings:\n` +
                  prepResult.warnings.map((w) => `    • ${w}`).join("\n") +
                  "\n";
              }

              responseText +=
                `\n✅ Receptor is ready for docking!\n` +
                `   PDBQT file: ${prepResult.outputPath}\n` +
                `\n💡 NEXT STEPS:\n` +
                `  • Prepare your ligand with prepare_ligand\n` +
                `  • Then run molecular docking with the dock tool (M3)`;
            } catch (prepErr) {
              const errMsg =
                prepErr instanceof DockMCPError
                  ? `${prepErr.message}${prepErr.details ? `\n${prepErr.details}` : ""}`
                  : `${prepErr instanceof Error ? prepErr.message : String(prepErr)}`;

              responseText +=
                `\n❌ PDBQT CONVERSION FAILED\n\n` +
                `  ${errMsg}\n\n` +
                `  The cleaned PDB file is still available at: ${cleanReport.outputPath}\n` +
                `  You can try:\n` +
                `  • Using a different backend (preferred_backend parameter)\n` +
                `  • Removing more HETATM records (remove_het_atoms=true)\n` +
                `  • Selecting a single chain (chains parameter)\n` +
                `  • Using skip_pdbqt_conversion=true to just clean the file`;
            }
          }
        } else {
          responseText +=
            `\n📄 PDBQT conversion was skipped (skip_pdbqt_conversion=true).\n` +
            `  Cleaned PDB file: ${cleanReport.outputPath}\n` +
            `  Run prepare_receptor again without skip_pdbqt_conversion to convert.`;
        }

        return {
          content: [{ type: "text" as const, text: responseText }],
        };
      } catch (err) {
        const message =
          err instanceof DockMCPError
            ? `❌ ${err.message}${err.details ? `\n\n${err.details}` : ""}`
            : `❌ Unexpected error during receptor preparation: ${err instanceof Error ? err.message : String(err)}`;

        logError("prepare_receptor failed", err);

        return {
          content: [{ type: "text" as const, text: message }],
          isError: true,
        };
      }
    }
  );
}
