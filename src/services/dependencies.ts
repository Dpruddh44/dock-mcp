/**
 * DockMCP — Dependency Detector
 * ===============================
 * Auto-detects which preparation backends are available on the system:
 *   1. Meeko  (mk_prepare_ligand.py / mk_prepare_receptor.py)
 *   2. ADFR Suite (prepare_receptor / prepare_ligand)
 *   3. Open Babel (obabel)
 *
 * Returns the best available backend and helpful install instructions
 * if nothing is found.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, constants } from "node:fs/promises";
import { log, logError } from "../utils.js";

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type PrepBackend = "meeko" | "adfr" | "obabel";

export interface DetectedBackend {
  name: PrepBackend;
  version: string;
  receptorCmd: string;
  ligandCmd: string;
  /** Extra info (e.g., Python path, install location) */
  details: string;
}

export interface DependencyStatus {
  available: DetectedBackend[];
  preferred: DetectedBackend | null;
  vinaCmd: string | null;
  /** Human-readable report for LLM consumption */
  report: string;
}

// ---------------------------------------------------------------------------
// Detection helpers
// ---------------------------------------------------------------------------

async function tryCommand(
  cmd: string,
  args: string[],
  timeoutMs: number = 10_000
): Promise<{ stdout: string; stderr: string } | null> {
  try {
    const result = await execFileAsync(cmd, args, {
      timeout: timeoutMs,
      windowsHide: true,
      shell: true,
    });
    return { stdout: result.stdout, stderr: result.stderr };
  } catch (err: any) {
    const stdoutStr = err.stdout ?? "";
    const stderrStr = err.stderr ?? "";

    // Recognize command not found on Windows/Unix
    if (
      err.code === "ENOENT" ||
      err.code === 127 ||
      stderrStr.includes("is not recognized") ||
      stderrStr.includes("not found") ||
      stderrStr.includes("No such file or directory") ||
      stderrStr.includes("No module named")
    ) {
      return null;
    }

    // Some tools exit with non-zero for --version/--help but still output useful info
    if (stdoutStr || stderrStr) {
      return { stdout: stdoutStr, stderr: stderrStr };
    }
    return null;
  }
}

function extractVersion(output: string): string {
  // Try common version patterns
  const patterns = [
    /(\d+\.\d+(?:\.\d+)?(?:[.-]\w+)?)/,
    /version\s+(\S+)/i,
    /v(\d+\.\d+\.\d+)/,
  ];
  for (const pattern of patterns) {
    const match = output.match(pattern);
    if (match) return match[1];
  }
  return "unknown";
}

// ---------------------------------------------------------------------------
// Detect Meeko
// ---------------------------------------------------------------------------

async function detectMeeko(): Promise<DetectedBackend | null> {
  log("Checking for Meeko...");

  // Try mk_prepare_ligand.py --help
  const ligandResult = await tryCommand("mk_prepare_ligand.py", ["--help"]);
  if (!ligandResult) {
    // Also try as a Python module
    const modResult = await tryCommand("python", ["-m", "meeko", "--version"]);
    if (!modResult) {
      // Try python3
      const mod3Result = await tryCommand("python3", ["-m", "meeko", "--version"]);
      if (!mod3Result) return null;
    }
  }

  // Check for receptor preparation too
  const receptorResult = await tryCommand("mk_prepare_receptor.py", ["--help"]);

  const version = extractVersion(
    ligandResult?.stdout ?? ligandResult?.stderr ?? ""
  );

  const backend: DetectedBackend = {
    name: "meeko",
    version,
    ligandCmd: "mk_prepare_ligand.py",
    receptorCmd: receptorResult
      ? "mk_prepare_receptor.py"
      : "mk_prepare_receptor.py",
    details: receptorResult
      ? "Full Meeko installation (ligand + receptor)"
      : "Meeko ligand preparation available (receptor prep may require ADFR Suite)",
  };

  log(`Found Meeko: ${backend.details}`);
  return backend;
}

// ---------------------------------------------------------------------------
// Detect ADFR Suite
// ---------------------------------------------------------------------------

async function detectADFR(): Promise<DetectedBackend | null> {
  log("Checking for ADFR Suite...");

  // Try prepare_receptor (the new ADFR Suite command name)
  let receptorCmd = "prepare_receptor";
  let receptorResult = await tryCommand(receptorCmd, ["--help"]);

  // Fallback to legacy MGLTools script names
  if (!receptorResult) {
    receptorCmd = "prepare_receptor4.py";
    receptorResult = await tryCommand(receptorCmd, ["--help"]);
  }
  if (!receptorResult) {
    receptorCmd = "pythonsh";
    // MGLTools uses its own Python (pythonsh)
    receptorResult = await tryCommand("pythonsh", [
      "prepare_receptor4.py",
      "--help",
    ]);
    if (receptorResult) {
      receptorCmd = "pythonsh prepare_receptor4.py";
    }
  }

  if (!receptorResult) return null;

  // Check for ligand prep
  let ligandCmd = "prepare_ligand";
  let ligandResult = await tryCommand(ligandCmd, ["--help"]);
  if (!ligandResult) {
    ligandCmd = "prepare_ligand4.py";
    ligandResult = await tryCommand(ligandCmd, ["--help"]);
  }

  const version = extractVersion(
    receptorResult.stdout + receptorResult.stderr
  );

  const backend: DetectedBackend = {
    name: "adfr",
    version,
    receptorCmd,
    ligandCmd: ligandResult ? ligandCmd : ligandCmd,
    details: `ADFR Suite / MGLTools (receptor: ${receptorCmd}, ligand: ${ligandCmd})`,
  };

  log(`Found ADFR Suite: ${backend.details}`);
  return backend;
}

// ---------------------------------------------------------------------------
// Detect Open Babel
// ---------------------------------------------------------------------------

async function detectObabel(): Promise<DetectedBackend | null> {
  log("Checking for Open Babel...");

  const result = await tryCommand("obabel", ["-V"]);
  if (!result) return null;

  const version = extractVersion(result.stdout + result.stderr);

  const backend: DetectedBackend = {
    name: "obabel",
    version,
    receptorCmd: "obabel",
    ligandCmd: "obabel",
    details: `Open Babel ${version} — universal fallback for file conversion`,
  };

  log(`Found Open Babel: ${backend.details}`);
  return backend;
}

// ---------------------------------------------------------------------------
// Detect Vina
// ---------------------------------------------------------------------------

async function detectVina(): Promise<string | null> {
  log("Checking for AutoDock Vina...");

  let result = await tryCommand("vina", ["--help"]);
  if (result) return "vina";

  result = await tryCommand("vina.exe", ["--help"]);
  if (result) return "vina.exe";

  return null;
}

// ---------------------------------------------------------------------------
// Main Detection
// ---------------------------------------------------------------------------

let cachedStatus: DependencyStatus | null = null;

/**
 * Detect all available preparation backends.
 * Results are cached after the first call.
 */
export async function detectDependencies(
  forceRefresh: boolean = false
): Promise<DependencyStatus> {
  if (cachedStatus && !forceRefresh) return cachedStatus;

  const available: DetectedBackend[] = [];

  // Detect in parallel
  const [meeko, adfr, obabel, vinaCmd] = await Promise.all([
    detectMeeko().catch(() => null),
    detectADFR().catch(() => null),
    detectObabel().catch(() => null),
    detectVina().catch(() => null),
  ]);

  if (meeko) available.push(meeko);
  if (adfr) available.push(adfr);
  if (obabel) available.push(obabel);

  // Preference: meeko > adfr > obabel
  const preferred = available[0] ?? null;

  // Build report
  let report = "";
  if (available.length === 0) {
    report =
      "⚠️  NO PREPARATION BACKENDS FOUND\n\n" +
      "To prepare molecules for docking, you need at least one of these tools installed:\n\n" +
      "1. **Meeko** (recommended — modern, pip-installable):\n" +
      "   ```\n" +
      "   pip install meeko\n" +
      "   ```\n" +
      "   Requires RDKit: `conda install -c conda-forge rdkit`\n\n" +
      "2. **ADFR Suite** (classic, from Scripps):\n" +
      "   Download from https://ccsb.scripps.edu/adfr/downloads/\n" +
      "   Add the `bin` folder to your PATH\n\n" +
      "3. **Open Babel** (universal fallback):\n" +
      "   Download from https://openbabel.org/wiki/Category:Installation\n" +
      "   Or: `conda install -c conda-forge openbabel`\n\n" +
      "After installing, restart DockMCP.";
  } else {
    report =
      `✅ Found ${available.length} preparation backend(s):\n\n` +
      available
        .map(
          (b, i) =>
            `${i + 1}. **${b.name.toUpperCase()}** v${b.version}\n   ${b.details}`
        )
        .join("\n\n") +
      `\n\nUsing: **${preferred!.name.toUpperCase()}** as primary backend.`;
  }

  if (vinaCmd) {
    report += `\n\n✅ Found AutoDock Vina: ${vinaCmd}`;
  } else {
    report += `\n\n⚠️ AutoDock Vina not found. The run_docking tool will fail. Please install Vina and add it to your PATH.`;
  }

  cachedStatus = { available, preferred, vinaCmd, report };
  return cachedStatus;
}

/**
 * Clear the cached dependency status (useful after install).
 */
export function clearDependencyCache(): void {
  cachedStatus = null;
}

// ---------------------------------------------------------------------------
// Install instructions for the LLM
// ---------------------------------------------------------------------------

export const INSTALL_INSTRUCTIONS: Record<PrepBackend, string> = {
  meeko:
    "Install Meeko:\n" +
    "  1. Install RDKit: conda install -c conda-forge rdkit\n" +
    "  2. Install Meeko: pip install meeko\n" +
    "  3. Verify: mk_prepare_ligand.py --help",
  adfr:
    "Install ADFR Suite:\n" +
    "  1. Download from https://ccsb.scripps.edu/adfr/downloads/\n" +
    "  2. Run the installer\n" +
    "  3. Add the bin directory to your PATH\n" +
    "  4. Verify: prepare_receptor --help",
  obabel:
    "Install Open Babel:\n" +
    "  1. Download from https://openbabel.org/wiki/Category:Installation\n" +
    "  2. Or: conda install -c conda-forge openbabel\n" +
    "  3. Verify: obabel -V",
};
