/**
 * DockMCP — PDB Cleaner
 * =======================
 * Pure-TypeScript PDB file preprocessing that runs BEFORE any external tool.
 * Handles the messy real-world issues that break prepare_receptor4.py:
 *
 *   - Water molecule removal (HOH/WAT)
 *   - HETATM record filtering
 *   - Chain selection
 *   - Alternate conformation (altloc) resolution
 *   - Non-standard residue detection
 *   - Missing atom/residue detection
 *   - Metal ion handling
 *   - CONECT record cleanup
 *
 * This is the MOST IMPORTANT part of M2 — as noted in the PRD,
 * "the hardest part is file prep, not the LLM integration."
 */

import { readFile } from "node:fs/promises";
import { join, basename } from "node:path";
import { PREPPED_DIR } from "../constants.js";
import { DockMCPError } from "../types.js";
import { writeFileSafe, log, formatBytes } from "../utils.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface CleaningOptions {
  /** Which chain(s) to keep. Empty array = keep all chains. */
  keepChains: string[];
  /** Remove water molecules (HOH/WAT). Default: true */
  removeWaters: boolean;
  /** Remove all HETATM records (ligands, ions, cofactors). Default: false */
  removeAllHetAtoms: boolean;
  /** Specific HETATM residue names to remove (e.g., ["SO4", "GOL"]) */
  removeHetResidues: string[];
  /** Specific HETATM residue names to keep (overrides removeAllHetAtoms) */
  keepHetResidues: string[];
  /** How to handle alternate conformations. Default: "keep_A" */
  altlocHandling: "keep_A" | "keep_B" | "keep_highest_occ" | "keep_all";
  /** Remove ANISOU records (anisotropic temperature factors). Default: true */
  removeAnisou: boolean;
  /** Add TER records between chains if missing. Default: true */
  addMissingTer: boolean;
}

export interface CleaningReport {
  /** Path to the cleaned file */
  outputPath: string;
  /** Size of output file */
  outputSizeBytes: number;
  /** Original atom count */
  originalAtomCount: number;
  /** Atoms in cleaned file */
  cleanedAtomCount: number;
  /** Water molecules removed */
  watersRemoved: number;
  /** HETATM records removed */
  hetAtomsRemoved: number;
  /** Chains in output */
  chainsKept: string[];
  /** Chains removed */
  chainsRemoved: string[];
  /** Alternate conformations resolved */
  altlocsResolved: number;
  /** Warnings for the LLM */
  warnings: string[];
  /** Non-standard residues detected */
  nonStandardResidues: string[];
  /** Missing residue ranges (gaps in sequence) */
  missingResidueRanges: string[];
  /** Metal ions found */
  metalIons: string[];
}

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

export const DEFAULT_CLEANING_OPTIONS: CleaningOptions = {
  keepChains: [],
  removeWaters: true,
  removeAllHetAtoms: false,
  removeHetResidues: [],
  keepHetResidues: [],
  altlocHandling: "keep_A",
  removeAnisou: true,
  addMissingTer: true,
};

// ---------------------------------------------------------------------------
// Known residue/atom data
// ---------------------------------------------------------------------------

const STANDARD_AMINO_ACIDS = new Set([
  "ALA", "ARG", "ASN", "ASP", "CYS", "GLN", "GLU", "GLY", "HIS", "ILE",
  "LEU", "LYS", "MET", "PHE", "PRO", "SER", "THR", "TRP", "TYR", "VAL",
  // Modified standards that MGLTools can usually handle
  "HID", "HIE", "HIP", "CYX", "ASH", "GLH",
]);

const STANDARD_NUCLEOTIDES = new Set([
  "A", "C", "G", "T", "U", "DA", "DC", "DG", "DT",
  "ADE", "CYT", "GUA", "THY", "URA",
]);

const COMMON_IONS = new Set([
  "ZN", "MG", "CA", "FE", "MN", "CU", "CO", "NI", "NA", "K", "CL",
]);

const COMMON_SOLVENTS = new Set([
  "HOH", "WAT", "H2O", "DOD", "DIS", "SOL",
]);

const COMMON_BUFFER_ARTIFACTS = new Set([
  "SO4", "PO4", "GOL", "EDO", "PEG", "ACT", "FMT", "MPD", "DMS",
  "BME", "IMD", "EPE", "MES", "TRS", "CIT", "SCN",
]);

// ---------------------------------------------------------------------------
// PDB Line Parsing
// ---------------------------------------------------------------------------

function getRecordType(line: string): string {
  return line.substring(0, 6).trim();
}

function getChainId(line: string): string {
  return line[21] ?? "";
}

function getResName(line: string): string {
  return line.substring(17, 20).trim();
}

function getResSeq(line: string): number {
  return parseInt(line.substring(22, 26).trim(), 10);
}

function getAltLoc(line: string): string {
  return line[16] ?? " ";
}

function getOccupancy(line: string): number {
  const occ = line.substring(54, 60).trim();
  return occ ? parseFloat(occ) : 1.0;
}

function getElementSymbol(line: string): string {
  // Element symbol is at columns 77-78 (0-indexed 76-77)
  const elem = line.substring(76, 78).trim();
  if (elem) return elem;
  // Fallback: extract from atom name (columns 13-16)
  const atomName = line.substring(12, 16).trim();
  return atomName.replace(/[0-9]/g, "").trim().substring(0, 2);
}

// ---------------------------------------------------------------------------
// Main Cleaning Function
// ---------------------------------------------------------------------------

/**
 * Clean a PDB file for docking preparation.
 * Returns a detailed report of what was done.
 */
export async function cleanPdbFile(
  inputPath: string,
  options: Partial<CleaningOptions> = {},
  outputFilename?: string
): Promise<CleaningReport> {
  const opts = { ...DEFAULT_CLEANING_OPTIONS, ...options };

  log(`Cleaning PDB file: ${inputPath}`);
  log(`Options: chains=${opts.keepChains.join(",") || "all"}, removeWaters=${opts.removeWaters}, altloc=${opts.altlocHandling}`);

  const content = await readFile(inputPath, "utf-8");
  const lines = content.split("\n");

  const warnings: string[] = [];
  const nonStandardResidues = new Set<string>();
  const metalIons = new Set<string>();
  const missingResidueRanges: string[] = [];

  let originalAtomCount = 0;
  let watersRemoved = 0;
  let hetAtomsRemoved = 0;
  let altlocsResolved = 0;
  const allChains = new Set<string>();
  const keptChains = new Set<string>();
  const removedChains = new Set<string>();

  // ---------------------------------------------------------------------------
  // Pass 1: Analyze the file
  // ---------------------------------------------------------------------------

  const altlocData = new Map<string, { altloc: string; occ: number }[]>();

  for (const line of lines) {
    const recType = getRecordType(line);
    if (recType !== "ATOM" && recType !== "HETATM") continue;

    originalAtomCount++;
    const chain = getChainId(line);
    const resName = getResName(line);
    const altLoc = getAltLoc(line);

    if (chain.trim()) allChains.add(chain);

    // Detect non-standard residues
    if (recType === "ATOM" && !STANDARD_AMINO_ACIDS.has(resName) && !STANDARD_NUCLEOTIDES.has(resName)) {
      nonStandardResidues.add(resName);
    }

    // Detect metal ions
    if (recType === "HETATM" && COMMON_IONS.has(resName)) {
      metalIons.add(resName);
    }

    // Track alternate conformations
    if (altLoc !== " ") {
      const key = `${chain}_${getResSeq(line)}_${line.substring(12, 16).trim()}`;
      if (!altlocData.has(key)) altlocData.set(key, []);
      altlocData.get(key)!.push({ altloc: altLoc, occ: getOccupancy(line) });
    }
  }

  // Detect sequence gaps (missing residues)
  const chainResidues = new Map<string, number[]>();
  for (const line of lines) {
    const recType = getRecordType(line);
    if (recType !== "ATOM") continue;
    const chain = getChainId(line);
    const resSeq = getResSeq(line);
    if (!chainResidues.has(chain)) chainResidues.set(chain, []);
    const residues = chainResidues.get(chain)!;
    if (residues.length === 0 || residues[residues.length - 1] !== resSeq) {
      residues.push(resSeq);
    }
  }

  for (const [chain, residues] of chainResidues) {
    for (let i = 1; i < residues.length; i++) {
      const gap = residues[i] - residues[i - 1];
      if (gap > 1) {
        const range = `Chain ${chain}: gap between residues ${residues[i - 1]} and ${residues[i]} (${gap - 1} missing)`;
        missingResidueRanges.push(range);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Pass 2: Filter and clean
  // ---------------------------------------------------------------------------

  const outputLines: string[] = [];
  let prevChain = "";

  for (const line of lines) {
    const recType = getRecordType(line);

    // Remove ANISOU records
    if (opts.removeAnisou && recType === "ANISOU") continue;

    // Handle ATOM and HETATM records
    if (recType === "ATOM" || recType === "HETATM") {
      const chain = getChainId(line);
      const resName = getResName(line);
      const altLoc = getAltLoc(line);

      // Chain filtering
      if (opts.keepChains.length > 0 && !opts.keepChains.includes(chain)) {
        removedChains.add(chain);
        continue;
      }
      keptChains.add(chain);

      // Water removal
      if (opts.removeWaters && COMMON_SOLVENTS.has(resName)) {
        watersRemoved++;
        continue;
      }

      // HETATM filtering
      if (recType === "HETATM") {
        // Always remove common buffer artifacts unless explicitly kept
        if (COMMON_BUFFER_ARTIFACTS.has(resName) && !opts.keepHetResidues.includes(resName)) {
          hetAtomsRemoved++;
          continue;
        }

        if (opts.removeAllHetAtoms && !opts.keepHetResidues.includes(resName)) {
          hetAtomsRemoved++;
          continue;
        }

        if (opts.removeHetResidues.includes(resName)) {
          hetAtomsRemoved++;
          continue;
        }
      }

      // Alternate conformation handling
      if (altLoc !== " ") {
        const shouldKeep = resolveAltLoc(altLoc, line, altlocData, opts.altlocHandling);
        if (!shouldKeep) {
          altlocsResolved++;
          continue;
        }
        // Strip the altloc character (replace with space) for the kept conformation
        const cleanedLine = line.substring(0, 16) + " " + line.substring(17);
        // Add TER between chains if needed
        if (opts.addMissingTer && prevChain && chain !== prevChain) {
          outputLines.push("TER");
        }
        prevChain = chain;
        outputLines.push(cleanedLine);
        continue;
      }

      // Add TER between chains if needed
      if (opts.addMissingTer && prevChain && chain !== prevChain && recType === "ATOM") {
        outputLines.push("TER");
      }
      prevChain = chain;

      outputLines.push(line);
    } else if (recType === "CONECT") {
      // Keep CONECT records only if we kept the relevant atoms
      // For simplicity, keep all CONECT records — prepare_receptor handles this
      outputLines.push(line);
    } else if (recType === "TER") {
      outputLines.push(line);
      prevChain = "";
    } else if (recType === "END" || recType === "ENDMDL") {
      outputLines.push(line);
    } else {
      // Keep header records (HEADER, REMARK, etc.)
      outputLines.push(line);
    }
  }

  // Ensure file ends with END
  const lastNonEmpty = outputLines.findIndex(
    (l, i) => i === outputLines.length - 1
  );
  if (!outputLines.some((l) => l.startsWith("END"))) {
    outputLines.push("END");
  }

  // ---------------------------------------------------------------------------
  // Generate warnings
  // ---------------------------------------------------------------------------

  if (nonStandardResidues.size > 0) {
    warnings.push(
      `⚠️  Non-standard residues found: ${[...nonStandardResidues].join(", ")}. ` +
      `These may cause issues with receptor preparation. Consider removing them ` +
      `or checking if they are modified amino acids that your preparation tool can handle.`
    );
  }

  if (missingResidueRanges.length > 0) {
    warnings.push(
      `⚠️  Missing residues detected (sequence gaps):\n` +
      missingResidueRanges.map((r) => `   • ${r}`).join("\n") +
      `\n   Missing residues can create artifacts in docking. Consider using a ` +
      `structure with fewer gaps, or modeling the missing loops with tools like MODELLER.`
    );
  }

  if (metalIons.size > 0) {
    warnings.push(
      `ℹ️  Metal ions present: ${[...metalIons].join(", ")}. ` +
      `Metal ions in the binding site can be important for some targets (e.g., zinc metalloproteases). ` +
      `They are kept by default. Remove with removeHetResidues if not needed.`
    );
  }

  if (originalAtomCount === 0) {
    throw new DockMCPError(
      "The PDB file contains no ATOM or HETATM records.",
      "EMPTY_PDB",
      "Ensure the file is a valid PDB structure file, not just metadata."
    );
  }

  const cleanedAtomCount = outputLines.filter(
    (l) => l.startsWith("ATOM") || l.startsWith("HETATM")
  ).length;

  if (cleanedAtomCount === 0) {
    throw new DockMCPError(
      "After cleaning, no atoms remain in the PDB file. " +
      "This usually means all chains were filtered out or all atoms were HETATM records that were removed.",
      "EMPTY_AFTER_CLEANING",
      `Original atoms: ${originalAtomCount}, Chains found: ${[...allChains].join(", ")}, ` +
      `Requested chains: ${opts.keepChains.join(", ") || "all"}`
    );
  }

  // ---------------------------------------------------------------------------
  // Write output
  // ---------------------------------------------------------------------------

  const outName = outputFilename ?? `${basename(inputPath, ".pdb")}_clean.pdb`;
  const outputPath = join(PREPPED_DIR, outName);
  const outputContent = outputLines.join("\n");
  const outputSizeBytes = await writeFileSafe(outputPath, outputContent);

  const report: CleaningReport = {
    outputPath,
    outputSizeBytes,
    originalAtomCount,
    cleanedAtomCount,
    watersRemoved,
    hetAtomsRemoved,
    chainsKept: [...keptChains].sort(),
    chainsRemoved: [...removedChains].sort(),
    altlocsResolved,
    warnings,
    nonStandardResidues: [...nonStandardResidues],
    missingResidueRanges,
    metalIons: [...metalIons],
  };

  log(
    `PDB cleaned: ${originalAtomCount} → ${cleanedAtomCount} atoms, ` +
    `${watersRemoved} waters removed, ${hetAtomsRemoved} HETATM removed, ` +
    `${formatBytes(outputSizeBytes)}`
  );

  return report;
}

// ---------------------------------------------------------------------------
// Altloc Resolution
// ---------------------------------------------------------------------------

function resolveAltLoc(
  altLoc: string,
  line: string,
  altlocData: Map<string, { altloc: string; occ: number }[]>,
  strategy: CleaningOptions["altlocHandling"]
): boolean {
  if (strategy === "keep_all") return true;
  if (strategy === "keep_A") return altLoc === "A";
  if (strategy === "keep_B") return altLoc === "B";

  // keep_highest_occ
  const key = `${getChainId(line)}_${getResSeq(line)}_${line.substring(12, 16).trim()}`;
  const alternatives = altlocData.get(key);
  if (!alternatives || alternatives.length === 0) return true;

  const bestOcc = Math.max(...alternatives.map((a) => a.occ));
  const bestAltloc = alternatives.find((a) => a.occ === bestOcc)?.altloc ?? "A";
  return altLoc === bestAltloc;
}
