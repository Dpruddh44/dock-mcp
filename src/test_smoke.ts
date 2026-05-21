/**
 * DockMCP — Smoke Test
 * =====================
 * Quick validation that fetch_protein and fetch_ligand work end-to-end.
 * Run with: node dist/test_smoke.js
 */

import { fetchProteinStructure, fetchProteinMetadata } from "./services/protein.js";
import { fetchLigandStructure, fetchLigandProperties } from "./services/ligand.js";

async function test() {
  console.log("=== DockMCP Smoke Test ===\n");

  // Test 1: Fetch protein
  console.log("--- Test 1: fetch_protein('1CX2') ---");
  try {
    const protein = await fetchProteinStructure("1CX2");
    console.log("  ✅ PDB downloaded:", protein.filePath);
    console.log("  Size:", protein.sizeBytes, "bytes");

    const meta = await fetchProteinMetadata("1CX2");
    console.log("  Title:", meta.title);
    console.log("  Method:", meta.experimentalMethod);
    console.log("  Resolution:", meta.resolution);
  } catch (err) {
    console.error("  ❌ FAILED:", err);
  }

  console.log();

  // Test 2: Fetch ligand by name
  console.log('--- Test 2: fetch_ligand("celecoxib") ---');
  try {
    const ligand = await fetchLigandStructure("celecoxib", true);
    console.log("  ✅ SDF downloaded:", ligand.filePath);
    console.log("  Size:", ligand.sizeBytes, "bytes");
    console.log("  Detected type:", ligand.identifierType);

    const props = await fetchLigandProperties("celecoxib");
    console.log("  Formula:", props.molecularFormula);
    console.log("  Weight:", props.molecularWeight, "Da");
    console.log("  SMILES:", props.canonicalSmiles);
  } catch (err) {
    console.error("  ❌ FAILED:", err);
  }

  console.log();

  // Test 3: Fetch ligand by CID
  console.log('--- Test 3: fetch_ligand("2244") [aspirin CID] ---');
  try {
    const ligand = await fetchLigandStructure("2244", true);
    console.log("  ✅ SDF downloaded:", ligand.filePath);
    console.log("  Detected type:", ligand.identifierType);
  } catch (err) {
    console.error("  ❌ FAILED:", err);
  }

  console.log();

  // Test 4: Invalid PDB ID
  console.log('--- Test 4: fetch_protein("ZZZZ") [should fail gracefully] ---');
  try {
    await fetchProteinStructure("ZZZZ");
    console.error("  ❌ Should have thrown an error!");
  } catch (err: any) {
    console.log("  ✅ Correctly failed:", err.message?.slice(0, 100));
  }

  console.log("\n=== All smoke tests complete ===");
}

test().catch(console.error);
