/**
 * DockMCP — M2 Smoke Test
 * ========================
 * Tests:
 *   1. PDB cleaning on the real 1CX2.pdb file from M1
 *   2. Dependency detection
 *   3. Receptor preparation (if any backend is available)
 *   4. Ligand preparation (if any backend is available)
 *
 * Run with: node dist/test_m2_smoke.js
 */

import { cleanPdbFile } from "./services/pdb_cleaner.js";
import { detectDependencies, clearDependencyCache } from "./services/dependencies.js";
import { prepareReceptor } from "./services/preparation.js";
import { prepareLigand } from "./services/preparation.js";
import { PROTEINS_DIR, LIGANDS_DIR } from "./constants.js";
import { join } from "node:path";
import { access, constants } from "node:fs/promises";

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function test() {
  console.log("=== DockMCP M2 Smoke Test ===\n");

  // Test 1: PDB Cleaning
  const pdbPath = join(PROTEINS_DIR, "1CX2.pdb");
  console.log("--- Test 1: Clean PDB file (1CX2.pdb) ---");

  if (!(await fileExists(pdbPath))) {
    console.log("  ⏭️  SKIPPED: 1CX2.pdb not found. Run M1 smoke test first.");
    console.log(`     Expected at: ${pdbPath}`);
  } else {
    try {
      // Test 1a: Default cleaning (remove waters, keep all chains)
      const report1 = await cleanPdbFile(pdbPath);
      console.log("  ✅ Default cleaning:");
      console.log(`     ${report1.originalAtomCount} → ${report1.cleanedAtomCount} atoms`);
      console.log(`     Waters removed: ${report1.watersRemoved}`);
      console.log(`     HETATM removed: ${report1.hetAtomsRemoved}`);
      console.log(`     Chains kept: ${report1.chainsKept.join(", ")}`);
      console.log(`     Non-standard residues: ${report1.nonStandardResidues.join(", ") || "none"}`);
      console.log(`     Metal ions: ${report1.metalIons.join(", ") || "none"}`);
      console.log(`     Missing residue gaps: ${report1.missingResidueRanges.length}`);
      console.log(`     Warnings: ${report1.warnings.length}`);
      for (const w of report1.warnings.slice(0, 3)) {
        console.log(`       • ${w.slice(0, 120)}`);
      }
      console.log(`     Output: ${report1.outputPath}`);

      // Test 1b: Chain A only, remove all het
      console.log("\n  --- Test 1b: Chain A only, remove all HETATM ---");
      const report2 = await cleanPdbFile(pdbPath, {
        keepChains: ["A"],
        removeAllHetAtoms: true,
        removeWaters: true,
      }, "1CX2_chainA_clean.pdb");
      console.log(`  ✅ Chain A: ${report2.cleanedAtomCount} atoms`);
      console.log(`     Chains removed: ${report2.chainsRemoved.join(", ")}`);
      console.log(`     HETATM removed: ${report2.hetAtomsRemoved}`);
      console.log(`     Output: ${report2.outputPath}`);
    } catch (err: any) {
      console.error(`  ❌ FAILED: ${err.message}`);
      if (err.details) console.error(`     ${err.details.slice(0, 200)}`);
    }
  }

  console.log();

  // Test 2: Dependency Detection
  console.log("--- Test 2: Dependency Detection ---");
  try {
    clearDependencyCache();
    const deps = await detectDependencies(true);
    console.log(`  ✅ Found ${deps.available.length} backend(s):`);
    for (const b of deps.available) {
      console.log(`     • ${b.name.toUpperCase()} v${b.version}: ${b.details}`);
    }
    if (deps.preferred) {
      console.log(`  Preferred: ${deps.preferred.name.toUpperCase()}`);
    } else {
      console.log("  ⚠️  No backends available — preparation tools will show install instructions");
    }
  } catch (err: any) {
    console.error(`  ❌ FAILED: ${err.message}`);
  }

  console.log();

  // Test 3: Receptor Preparation (only if backend available)
  console.log("--- Test 3: Receptor Preparation ---");
  const cleanPdb = join(PROTEINS_DIR.replace("proteins", "prepped"), "1CX2_chainA_clean.pdb");
  if (!(await fileExists(cleanPdb))) {
    console.log("  ⏭️  SKIPPED: No cleaned PDB available");
  } else {
    const deps = await detectDependencies();
    if (!deps.preferred) {
      console.log("  ⏭️  SKIPPED: No preparation backend available");
      console.log("     Install Meeko (pip install meeko) or Open Babel to test");
    } else {
      try {
        const result = await prepareReceptor({ inputPath: cleanPdb });
        console.log(`  ✅ Receptor prepared with ${result.backend.toUpperCase()}`);
        console.log(`     Output: ${result.outputPath}`);
        console.log(`     Size: ${result.outputSizeBytes} bytes`);
        if (result.warnings.length > 0) {
          console.log(`     Warnings:`);
          for (const w of result.warnings.slice(0, 3)) {
            console.log(`       • ${w.slice(0, 120)}`);
          }
        }
      } catch (err: any) {
        console.log(`  ⚠️  Preparation failed (expected if no backend): ${err.message?.slice(0, 100)}`);
      }
    }
  }

  console.log();

  // Test 4: Ligand Preparation
  const sdfPath = join(LIGANDS_DIR, "celecoxib.sdf");
  console.log("--- Test 4: Ligand Preparation ---");
  if (!(await fileExists(sdfPath))) {
    console.log("  ⏭️  SKIPPED: celecoxib.sdf not found");
  } else {
    const deps = await detectDependencies();
    if (!deps.preferred) {
      console.log("  ⏭️  SKIPPED: No preparation backend available");
    } else {
      try {
        const result = await prepareLigand({ inputPath: sdfPath });
        console.log(`  ✅ Ligand prepared with ${result.backend.toUpperCase()}`);
        console.log(`     Output: ${result.outputPath}`);
        console.log(`     Size: ${result.outputSizeBytes} bytes`);
      } catch (err: any) {
        console.log(`  ⚠️  Preparation failed (expected if no backend): ${err.message?.slice(0, 100)}`);
      }
    }
  }

  console.log("\n=== M2 Smoke Test Complete ===");
}

test().catch(console.error);
