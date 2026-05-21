/**
 * DockMCP — Preparation Service
 * ===============================
 * Converts cleaned PDB/SDF files to PDBQT format using whichever
 * backend is available (Meeko > ADFR > Open Babel).
 *
 * Each backend has its own quirks:
 *   - Meeko:  Best quality, modern, pip-installable. Uses RDKit internally.
 *   - ADFR:   Classic MGLTools-based. Can be finicky with non-standard residues.
 *   - OBabel: Universal fallback. Produces usable PDBQT but with less control.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join, basename } from "node:path";
import { access, constants, stat } from "node:fs/promises";
import { PREPPED_DIR } from "../constants.js";
import { DockMCPError } from "../types.js";
import { log, logError, formatBytes, ensureDir } from "../utils.js";
import {
  detectDependencies,
  type DetectedBackend,
  type PrepBackend,
} from "./dependencies.js";

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PreparationResult {
  /** Path to the generated PDBQT file */
  outputPath: string;
  /** Size of output file */
  outputSizeBytes: number;
  /** Which backend was used */
  backend: PrepBackend;
  /** Command that was executed */
  command: string;
  /** Tool's stdout */
  stdout: string;
  /** Tool's stderr */
  stderr: string;
  /** Warnings from the tool */
  warnings: string[];
}

export interface ReceptorPrepOptions {
  /** Input PDB file path (ideally already cleaned) */
  inputPath: string;
  /** Output filename (without directory). Auto-generated if not provided. */
  outputFilename?: string;
  /** Add hydrogens. Default: true */
  addHydrogens: boolean;
  /** Remove non-polar hydrogens after adding. Default: true */
  removeNonpolarH: boolean;
  /** Repair missing atoms. Default: true */
  repairAtoms: boolean;
  /** Preferred backend. Auto-detected if not specified. */
  preferredBackend?: PrepBackend;
}

export interface LigandPrepOptions {
  /** Input file path (SDF, MOL2, or PDB) */
  inputPath: string;
  /** Output filename (without directory). Auto-generated if not provided. */
  outputFilename?: string;
  /** Add hydrogens at specific pH. Default: 7.4 */
  pH: number;
  /** Preferred backend. Auto-detected if not specified. */
  preferredBackend?: PrepBackend;
}

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

export const DEFAULT_RECEPTOR_PREP: Omit<ReceptorPrepOptions, "inputPath"> = {
  addHydrogens: true,
  removeNonpolarH: true,
  repairAtoms: true,
};

export const DEFAULT_LIGAND_PREP: Omit<LigandPrepOptions, "inputPath"> = {
  pH: 7.4,
};

// ---------------------------------------------------------------------------
// Helper: run external command
// ---------------------------------------------------------------------------

async function runCommand(
  cmd: string,
  args: string[],
  timeoutMs: number = 120_000
): Promise<{ stdout: string; stderr: string }> {
  log(`Running: ${cmd} ${args.join(" ")}`);

  try {
    const result = await execFileAsync(cmd, args, {
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024, // 10 MB
      windowsHide: true,
      shell: true,
    });
    return { stdout: result.stdout, stderr: result.stderr };
  } catch (err: any) {
    const stdout = err.stdout ?? "";
    const stderr = err.stderr ?? "";
    const exitCode = err.code ?? "unknown";

    // Build actionable error message
    const errMessage = err.message ?? "";
    let hint = "";

    if (errMessage.includes("ENOENT")) {
      hint = "The command was not found. Ensure the tool is installed and in your PATH.";
    } else if (errMessage.includes("ETIMEDOUT") || errMessage.includes("timeout")) {
      hint = "The command timed out. The input file may be too large or complex.";
    } else if (stderr.includes("sorry, no Gasteiger")) {
      hint =
        "Gasteiger charge calculation failed — the molecule may have unsupported atom types. " +
        "Try cleaning the PDB first (remove non-standard residues and HETATM records).";
    } else if (stderr.includes("Could not find atom")) {
      hint =
        "Missing atom detected. The structure may have incomplete residues. " +
        "Try running with repairAtoms=true or use a different structure.";
    } else if (stderr.includes("illegal residue")) {
      hint =
        "Non-standard residue detected. Remove it with the PDB cleaner or use a different tool.";
    }

    throw new DockMCPError(
      `Command failed (exit code ${exitCode}): ${cmd}`,
      "COMMAND_FAILED",
      `STDOUT:\n${stdout.slice(0, 1000)}\n\n` +
      `STDERR:\n${stderr.slice(0, 1000)}\n\n` +
      (hint ? `💡 HINT: ${hint}\n\n` : "") +
      `Full command: ${cmd} ${args.join(" ")}`
    );
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function getFileSize(path: string): Promise<number> {
  const s = await stat(path);
  return s.size;
}

// ---------------------------------------------------------------------------
// Receptor Preparation
// ---------------------------------------------------------------------------

/**
 * Prepare a receptor (protein) for docking by converting to PDBQT format.
 * Adds partial charges, atom types, and merges nonpolar hydrogens.
 */
export async function prepareReceptor(
  options: Partial<ReceptorPrepOptions> & { inputPath: string }
): Promise<PreparationResult> {
  const opts = { ...DEFAULT_RECEPTOR_PREP, ...options };

  // Verify input exists
  if (!(await fileExists(opts.inputPath))) {
    throw new DockMCPError(
      `Input file not found: ${opts.inputPath}`,
      "INPUT_NOT_FOUND",
      "Run fetch_protein first to download a PDB file, then clean it with prepare_receptor."
    );
  }

  // Determine output path
  const outName =
    opts.outputFilename ?? `${basename(opts.inputPath, ".pdb")}.pdbqt`;
  const outputPath = join(PREPPED_DIR, outName);
  await ensureDir(PREPPED_DIR);

  // Get available backend
  const deps = await detectDependencies();
  const backend = opts.preferredBackend
    ? deps.available.find((b) => b.name === opts.preferredBackend) ?? deps.preferred
    : deps.preferred;

  if (!backend) {
    throw new DockMCPError(
      "No preparation tool found on this system.",
      "NO_BACKEND",
      deps.report
    );
  }

  log(`Preparing receptor with ${backend.name.toUpperCase()} backend`);

  let result: PreparationResult;

  switch (backend.name) {
    case "meeko":
      result = await prepareReceptorMeeko(opts.inputPath, outputPath, opts, backend);
      break;
    case "adfr":
      result = await prepareReceptorADFR(opts.inputPath, outputPath, opts, backend);
      break;
    case "obabel":
      result = await prepareReceptorObabel(opts.inputPath, outputPath, opts);
      break;
    default:
      throw new DockMCPError(
        `Unknown backend: ${backend.name}`,
        "UNKNOWN_BACKEND"
      );
  }

  // Verify output was created
  if (!(await fileExists(outputPath))) {
    throw new DockMCPError(
      `Preparation appeared to succeed but output file was not created: ${outputPath}`,
      "OUTPUT_MISSING",
      `Backend: ${backend.name}\nSTDOUT: ${result.stdout.slice(0, 500)}\nSTDERR: ${result.stderr.slice(0, 500)}`
    );
  }

  result.outputSizeBytes = await getFileSize(outputPath);
  log(`Receptor prepared: ${formatBytes(result.outputSizeBytes)} at ${outputPath}`);

  return result;
}

// ---------------------------------------------------------------------------
// Ligand Preparation
// ---------------------------------------------------------------------------

/**
 * Prepare a ligand for docking by converting to PDBQT format.
 * Adds partial charges, sets torsion tree, assigns atom types.
 */
export async function prepareLigand(
  options: Partial<LigandPrepOptions> & { inputPath: string }
): Promise<PreparationResult> {
  const opts = { ...DEFAULT_LIGAND_PREP, ...options };

  // Verify input exists
  if (!(await fileExists(opts.inputPath))) {
    throw new DockMCPError(
      `Input file not found: ${opts.inputPath}`,
      "INPUT_NOT_FOUND",
      "Run fetch_ligand first to download an SDF file."
    );
  }

  // Determine output path
  const inputBase = basename(opts.inputPath).replace(/\.(sdf|mol2|pdb)$/i, "");
  const outName = opts.outputFilename ?? `${inputBase}.pdbqt`;
  const outputPath = join(PREPPED_DIR, outName);
  await ensureDir(PREPPED_DIR);

  // Get available backend
  const deps = await detectDependencies();
  const backend = opts.preferredBackend
    ? deps.available.find((b) => b.name === opts.preferredBackend) ?? deps.preferred
    : deps.preferred;

  if (!backend) {
    throw new DockMCPError(
      "No preparation tool found on this system.",
      "NO_BACKEND",
      deps.report
    );
  }

  log(`Preparing ligand with ${backend.name.toUpperCase()} backend`);

  let result: PreparationResult;

  switch (backend.name) {
    case "meeko":
      result = await prepareLigandMeeko(opts.inputPath, outputPath, opts, backend);
      break;
    case "adfr":
      result = await prepareLigandADFR(opts.inputPath, outputPath, opts, backend);
      break;
    case "obabel":
      result = await prepareLigandObabel(opts.inputPath, outputPath, opts);
      break;
    default:
      throw new DockMCPError(
        `Unknown backend: ${backend.name}`,
        "UNKNOWN_BACKEND"
      );
  }

  // Verify output was created
  if (!(await fileExists(outputPath))) {
    throw new DockMCPError(
      `Preparation appeared to succeed but output file was not created: ${outputPath}`,
      "OUTPUT_MISSING",
      `Backend: ${backend.name}\nSTDOUT: ${result.stdout.slice(0, 500)}\nSTDERR: ${result.stderr.slice(0, 500)}`
    );
  }

  result.outputSizeBytes = await getFileSize(outputPath);
  log(`Ligand prepared: ${formatBytes(result.outputSizeBytes)} at ${outputPath}`);

  return result;
}

// =============================================================================
// Backend Implementations: Receptor
// =============================================================================

async function prepareReceptorMeeko(
  inputPath: string,
  outputPath: string,
  opts: ReceptorPrepOptions,
  backend: DetectedBackend
): Promise<PreparationResult> {
  const args = [
    "--pdb", inputPath,
    "-o", outputPath,
  ];

  const { stdout, stderr } = await runCommand(backend.receptorCmd, args);
  const warnings = extractWarnings(stderr);

  return {
    outputPath,
    outputSizeBytes: 0,
    backend: "meeko",
    command: `${backend.receptorCmd} ${args.join(" ")}`,
    stdout,
    stderr,
    warnings,
  };
}

async function prepareReceptorADFR(
  inputPath: string,
  outputPath: string,
  opts: ReceptorPrepOptions,
  backend: DetectedBackend
): Promise<PreparationResult> {
  const args: string[] = [];

  // Handle the different command formats
  if (backend.receptorCmd.includes(" ")) {
    // e.g., "pythonsh prepare_receptor4.py"
    // Split handled by shell: true in execFile
  }

  args.push("-r", inputPath);
  args.push("-o", outputPath);

  if (opts.addHydrogens) {
    args.push("-A", "hydrogens");
  }
  if (opts.removeNonpolarH) {
    args.push("-U", "nphs");
  }
  if (opts.repairAtoms) {
    args.push("-C"); // check for and add missing atoms
  }

  const { stdout, stderr } = await runCommand(backend.receptorCmd, args);
  const warnings = extractWarnings(stderr);

  if (stderr.includes("sorry")) {
    warnings.push(
      "ADFR reported issues during preparation. Check stderr output above for details."
    );
  }

  return {
    outputPath,
    outputSizeBytes: 0,
    backend: "adfr",
    command: `${backend.receptorCmd} ${args.join(" ")}`,
    stdout,
    stderr,
    warnings,
  };
}

async function prepareReceptorObabel(
  inputPath: string,
  outputPath: string,
  opts: ReceptorPrepOptions
): Promise<PreparationResult> {
  const args = [
    inputPath,
    "-O", outputPath,
    "-xr", // rigid receptor
    "--partialcharge", "gasteiger",
  ];

  if (opts.addHydrogens) {
    args.push("-h");
  }

  const { stdout, stderr } = await runCommand("obabel", args);
  const warnings = extractWarnings(stderr);

  warnings.push(
    "ℹ️  Open Babel was used for receptor preparation. While functional, " +
    "Meeko or ADFR Suite typically produce better-quality PDBQT files for docking. " +
    "Consider installing one of those tools for improved results."
  );

  return {
    outputPath,
    outputSizeBytes: 0,
    backend: "obabel",
    command: `obabel ${args.join(" ")}`,
    stdout,
    stderr,
    warnings,
  };
}

// =============================================================================
// Backend Implementations: Ligand
// =============================================================================

async function prepareLigandMeeko(
  inputPath: string,
  outputPath: string,
  opts: LigandPrepOptions,
  backend: DetectedBackend
): Promise<PreparationResult> {
  const args = [
    "-i", inputPath,
    "-o", outputPath,
  ];

  // Meeko/mk_prepare_ligand.py handles pH internally if supported
  // The pH flag may differ between versions
  if (opts.pH !== 7.4) {
    args.push("--pH", opts.pH.toString());
  }

  const { stdout, stderr } = await runCommand(backend.ligandCmd, args);
  const warnings = extractWarnings(stderr);

  return {
    outputPath,
    outputSizeBytes: 0,
    backend: "meeko",
    command: `${backend.ligandCmd} ${args.join(" ")}`,
    stdout,
    stderr,
    warnings,
  };
}

async function prepareLigandADFR(
  inputPath: string,
  outputPath: string,
  opts: LigandPrepOptions,
  backend: DetectedBackend
): Promise<PreparationResult> {
  const args = [
    "-l", inputPath,
    "-o", outputPath,
    "-A", "hydrogens",
  ];

  const { stdout, stderr } = await runCommand(backend.ligandCmd, args);
  const warnings = extractWarnings(stderr);

  return {
    outputPath,
    outputSizeBytes: 0,
    backend: "adfr",
    command: `${backend.ligandCmd} ${args.join(" ")}`,
    stdout,
    stderr,
    warnings,
  };
}

async function prepareLigandObabel(
  inputPath: string,
  outputPath: string,
  opts: LigandPrepOptions
): Promise<PreparationResult> {
  const args = [
    inputPath,
    "-O", outputPath,
    "--partialcharge", "gasteiger",
    "-p", opts.pH.toString(), // Add H at pH
    "--gen3d",                // Ensure 3D coords
  ];

  const { stdout, stderr } = await runCommand("obabel", args);
  const warnings = extractWarnings(stderr);

  warnings.push(
    "ℹ️  Open Babel was used for ligand preparation. Torsion tree detection " +
    "may be less accurate than Meeko. Consider installing Meeko for better docking results."
  );

  return {
    outputPath,
    outputSizeBytes: 0,
    backend: "obabel",
    command: `obabel ${args.join(" ")}`,
    stdout,
    stderr,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Warning extraction
// ---------------------------------------------------------------------------

function extractWarnings(stderr: string): string[] {
  const warnings: string[] = [];
  const lines = stderr.split("\n");

  for (const line of lines) {
    const lower = line.toLowerCase();
    if (
      lower.includes("warning") ||
      lower.includes("missing") ||
      lower.includes("error") ||
      lower.includes("sorry") ||
      lower.includes("cannot") ||
      lower.includes("failed") ||
      lower.includes("unusual")
    ) {
      warnings.push(line.trim());
    }
  }

  return warnings;
}
