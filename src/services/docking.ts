/**
 * DockMCP — Docking Service
 * ===========================
 * Executes AutoDock Vina and parses the results.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join, basename } from "node:path";
import { access, constants } from "node:fs/promises";
import { RESULTS_DIR } from "../constants.js";
import { DockMCPError } from "../types.js";
import { log, ensureDir, fileExists } from "../utils.js";
import { detectDependencies } from "./dependencies.js";

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface DockingOptions {
  /** Path to receptor PDBQT */
  receptor: string;
  /** Path to ligand PDBQT */
  ligand: string;
  /** Center of grid box */
  center: [number, number, number];
  /** Size of grid box in Angstroms */
  size: [number, number, number];
  /** Exhaustiveness (default: 8) */
  exhaustiveness?: number;
  /** Maximum number of poses (default: 9) */
  numModes?: number;
  /** Maximum energy difference from best pose (default: 3.0 kcal/mol) */
  energyRange?: number;
  /** Optional custom output filename (without directory) */
  outputFilename?: string;
}

export interface DockingPose {
  mode: number;
  affinity: number; // kcal/mol
  rmsdLb: number;
  rmsdUb: number;
}

export interface DockingResult {
  /** Path to output PDBQT with docked poses */
  outputPath: string;
  /** Path to the log file (stdout) */
  logPath: string;
  /** Vina command executed */
  command: string;
  /** Parsed poses sorted by affinity */
  poses: DockingPose[];
  /** Execution time in seconds */
  executionTimeSec: number;
}

// ---------------------------------------------------------------------------
// Implementation
// ---------------------------------------------------------------------------

export async function runDocking(opts: DockingOptions): Promise<DockingResult> {
  const deps = await detectDependencies();
  if (!deps.vinaCmd) {
    throw new DockMCPError(
      "AutoDock Vina is not installed or not found in PATH.",
      "VINA_NOT_FOUND",
      "Please install AutoDock Vina to run molecular docking."
    );
  }

  // Validate inputs
  if (!(await fileExists(opts.receptor))) {
    throw new DockMCPError(`Receptor file not found: ${opts.receptor}`, "INPUT_MISSING");
  }
  if (!(await fileExists(opts.ligand))) {
    throw new DockMCPError(`Ligand file not found: ${opts.ligand}`, "INPUT_MISSING");
  }

  await ensureDir(RESULTS_DIR);

  // Generate output names
  const recBase = basename(opts.receptor, ".pdbqt");
  const ligBase = basename(opts.ligand, ".pdbqt");
  
  const outBase = opts.outputFilename 
    ? opts.outputFilename.replace(/\.pdbqt$/i, "")
    : `${ligBase}_docked_to_${recBase}`;

  const outputPath = join(RESULTS_DIR, `${outBase}.pdbqt`);
  const logPath = join(RESULTS_DIR, `${outBase}.log`);

  const args = [
    "--receptor", opts.receptor,
    "--ligand", opts.ligand,
    "--center_x", opts.center[0].toString(),
    "--center_y", opts.center[1].toString(),
    "--center_z", opts.center[2].toString(),
    "--size_x", opts.size[0].toString(),
    "--size_y", opts.size[1].toString(),
    "--size_z", opts.size[2].toString(),
    "--out", outputPath,
  ];

  if (opts.exhaustiveness) args.push("--exhaustiveness", opts.exhaustiveness.toString());
  if (opts.numModes) args.push("--num_modes", opts.numModes.toString());
  if (opts.energyRange) args.push("--energy_range", opts.energyRange.toString());

  log(`Running Vina: ${deps.vinaCmd} ${args.join(" ")}`);

  const startTime = Date.now();
  let stdout = "";
  
  try {
    const result = await execFileAsync(deps.vinaCmd, args, {
      timeout: 300_000, // 5 minute timeout for docking
      windowsHide: true,
      shell: true,
    });
    stdout = result.stdout;
  } catch (err: any) {
    throw new DockMCPError(
      `AutoDock Vina execution failed (exit code ${err.code ?? "unknown"})`,
      "VINA_FAILED",
      err.stderr || err.stdout || err.message
    );
  }

  const executionTimeSec = (Date.now() - startTime) / 1000;

  // Verify output was created
  if (!(await fileExists(outputPath))) {
    throw new DockMCPError(
      "Vina completed but output file was not generated.",
      "VINA_NO_OUTPUT",
      stdout
    );
  }

  // Write log file natively in TS
  const fs = await import("node:fs/promises");
  await fs.writeFile(logPath, stdout);

  // Parse poses
  const poses = parseVinaOutput(stdout);

  return {
    outputPath,
    logPath,
    command: `${deps.vinaCmd} ${args.join(" ")}`,
    poses,
    executionTimeSec,
  };
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

/**
 * Parses the stdout table from AutoDock Vina to extract pose data.
 * Table format:
 * mode |   affinity | dist from best mode
 *      | (kcal/mol) | rmsd l.b.| rmsd u.b.
 * -----+------------+----------+----------
 *    1         -8.5      0.000      0.000
 *    2         -7.9      1.234      2.345
 */
export function parseVinaOutput(stdout: string): DockingPose[] {
  const poses: DockingPose[] = [];
  const lines = stdout.split("\n");
  
  let inTable = false;
  
  for (const line of lines) {
    // Detect start of table
    if (line.includes("---+---") || line.includes("-----+----")) {
      inTable = true;
      continue;
    }
    
    if (inTable) {
      const trimmed = line.trim();
      if (!trimmed) break; // end of table usually followed by empty line
      
      // Parse: "   1         -8.5      0.000      0.000"
      const parts = trimmed.split(/\s+/);
      if (parts.length >= 4) {
        const mode = parseInt(parts[0], 10);
        const affinity = parseFloat(parts[1]);
        const rmsdLb = parseFloat(parts[2]);
        const rmsdUb = parseFloat(parts[3]);
        
        if (!isNaN(mode) && !isNaN(affinity)) {
          poses.push({ mode, affinity, rmsdLb, rmsdUb });
        }
      } else {
        break; // Malformed row or end of table
      }
    }
  }
  
  return poses;
}
