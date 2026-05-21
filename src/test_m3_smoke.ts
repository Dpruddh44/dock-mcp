/**
 * DockMCP — M3 Smoke Test
 * ========================
 * Tests:
 *   1. Vina output parser
 *   2. Vina execution (if installed)
 */

import { parseVinaOutput } from "./services/docking.js";
import { detectDependencies } from "./services/dependencies.js";

async function test() {
  console.log("=== DockMCP M3 Smoke Test ===\n");

  // Test 1: Parser
  console.log("--- Test 1: Vina Output Parser ---");
  const sampleOutput = `
WARNING: The search space volume > 27000 Angstrom^3 (See FAQ)
Detected 8 CPUs
Reading input ... done.
Setting up the scoring function ... done.
Analyzing the binding site ... done.
Using random seed: 1876527181
Performing search ... done.
Refining results ... done.

mode |   affinity | dist from best mode
     | (kcal/mol) | rmsd l.b.| rmsd u.b.
-----+------------+----------+----------
   1         -9.4      0.000      0.000
   2         -8.8      1.716      2.138
   3         -8.4      2.518      4.316
   4         -7.9      3.100      5.100

Writing output ... done.
  `;

  const poses = parseVinaOutput(sampleOutput);
  if (poses.length === 4 && poses[0].affinity === -9.4 && poses[1].rmsdLb === 1.716) {
    console.log("  ✅ Parser working correctly.");
    console.log(`     Extracted ${poses.length} poses. Best score: ${poses[0].affinity} kcal/mol`);
  } else {
    console.log("  ❌ Parser failed to extract poses correctly.");
    console.log(poses);
  }
  
  console.log();

  // Test 2: Vina dependency detection
  console.log("--- Test 2: Vina Detection ---");
  const deps = await detectDependencies();
  if (deps.vinaCmd) {
    console.log(`  ✅ Found Vina: ${deps.vinaCmd}`);
    // We don't run a full dock because we don't have guaranteed prepped files from M2
    // (M2 smoke test was skipped since no prep backend is installed).
    console.log("  ⏭️  Skipping full docking execution (needs prepped files).");
  } else {
    console.log("  ⚠️  Vina not found (expected on this system without it installed).");
  }

  console.log("\n=== M3 Smoke Test Complete ===");
}

test().catch(console.error);
