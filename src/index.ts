#!/usr/bin/env node
/**
 * DockMCP — Entry Point
 * ======================
 * MCP server for molecular docking workflows.
 *
 * Milestone 1 (M1): Fetch tools
 *   - fetch_protein: Download PDB structures from RCSB
 *   - fetch_ligand:  Download ligand SDFs from PubChem
 *
 * Milestone 2 (M2): Preparation tools
 *   - prepare_receptor: Clean PDB + convert to PDBQT
 *   - prepare_ligand:   Convert SDF/MOL2 to PDBQT
 *   - check_dependencies: Report available backends
 *
 * Communicates via stdio transport (stdin/stdout = MCP protocol, stderr = logs).
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { SERVER_NAME, SERVER_VERSION } from "./constants.js";
import { registerFetchProteinTool } from "./tools/fetch_protein.js";
import { registerFetchLigandTool } from "./tools/fetch_ligand.js";
import { registerPrepareReceptorTool } from "./tools/prepare_receptor.js";
import { registerPrepareLigandTool } from "./tools/prepare_ligand.js";
import { registerCheckDependenciesTool } from "./tools/check_dependencies.js";
import { registerRunDockingTool } from "./tools/run_docking.js";
import { log, logError, ensureDir } from "./utils.js";
import {
  WORKSPACE_DIR,
  PROTEINS_DIR,
  LIGANDS_DIR,
  PREPPED_DIR,
  RESULTS_DIR,
} from "./constants.js";
import { detectDependencies } from "./services/dependencies.js";

// ---------------------------------------------------------------------------
// Server Setup
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  log(`Starting ${SERVER_NAME} v${SERVER_VERSION}`);

  // Ensure workspace directories exist
  await Promise.all([
    ensureDir(WORKSPACE_DIR),
    ensureDir(PROTEINS_DIR),
    ensureDir(LIGANDS_DIR),
    ensureDir(PREPPED_DIR),
    ensureDir(RESULTS_DIR),
  ]);
  log(`Workspace ready at ${WORKSPACE_DIR}`);

  // Pre-detect dependencies (non-blocking, just for early logging)
  detectDependencies().then((deps) => {
    log(`Dependencies: ${deps.available.length} backend(s) found`);
    if (deps.preferred) {
      log(`  Preferred: ${deps.preferred.name} v${deps.preferred.version}`);
    } else {
      log(`  WARNING: No preparation backends found. prepare_receptor/prepare_ligand will fail.`);
    }
  }).catch((err) => {
    logError("Dependency detection failed (non-fatal)", err);
  });

  // Create MCP server
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  // Register M1 tools
  registerFetchProteinTool(server);
  registerFetchLigandTool(server);

  // Register M2 tools
  registerPrepareReceptorTool(server);
  registerPrepareLigandTool(server);
  registerCheckDependenciesTool(server);
  registerRunDockingTool(server);

  log("Registered tools: fetch_protein, fetch_ligand, prepare_receptor, prepare_ligand, check_dependencies, run_docking");

  // Connect via stdio transport
  const transport = new StdioServerTransport();
  await server.connect(transport);

  log("MCP server connected via stdio — ready for tool calls");
}

// ---------------------------------------------------------------------------
// Launch
// ---------------------------------------------------------------------------

main().catch((err) => {
  logError("Fatal error starting DockMCP", err);
  process.exit(1);
});
