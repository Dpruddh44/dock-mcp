/**
 * DockMCP — Constants & Configuration
 * ====================================
 * Central repository for API endpoints, file paths, defaults, and limits.
 */

import { homedir } from "node:os";
import { join } from "node:path";

// ---------------------------------------------------------------------------
// API Endpoints
// ---------------------------------------------------------------------------

/** RCSB PDB file download — append `{PDB_ID}.pdb` */
export const RCSB_DOWNLOAD_URL = "https://files.rcsb.org/download";

/** RCSB metadata API — append `/{PDB_ID}` for JSON entry data */
export const RCSB_DATA_API_URL = "https://data.rcsb.org/rest/v1/core/entry";

/** PubChem PUG REST base — see buildPubChemUrl() for full patterns */
export const PUBCHEM_BASE_URL =
  "https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound";

// ---------------------------------------------------------------------------
// Local Storage
// ---------------------------------------------------------------------------

/** Root workspace where all fetched/generated files are stored */
export const WORKSPACE_DIR = join(homedir(), ".dockmcp", "workspace");

/** Sub-directories within the workspace */
export const PROTEINS_DIR = join(WORKSPACE_DIR, "proteins");
export const LIGANDS_DIR = join(WORKSPACE_DIR, "ligands");
export const PREPPED_DIR = join(WORKSPACE_DIR, "prepped");
export const RESULTS_DIR = join(WORKSPACE_DIR, "results");

// ---------------------------------------------------------------------------
// Fetch Defaults
// ---------------------------------------------------------------------------

/** HTTP request timeout in milliseconds */
export const FETCH_TIMEOUT_MS = 30_000;

/** Max retries for transient HTTP errors (5xx, network) */
export const MAX_RETRIES = 2;

/** Delay between retries in ms */
export const RETRY_DELAY_MS = 1_000;

// ---------------------------------------------------------------------------
// PubChem Rate Limiting
// ---------------------------------------------------------------------------

/** PubChem allows max 5 requests/second — we'll be conservative */
export const PUBCHEM_MIN_REQUEST_INTERVAL_MS = 250;

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/** PDB IDs are exactly 4 alphanumeric characters */
export const PDB_ID_REGEX = /^[A-Za-z0-9]{4}$/;

/** Loose SMILES validation — just check for organic chemistry chars */
export const SMILES_REGEX = /^[A-Za-z0-9@+\-\[\]\(\)\\\/=#$.%:~]+$/;

// ---------------------------------------------------------------------------
// Server Metadata
// ---------------------------------------------------------------------------

export const SERVER_NAME = "dockmcp";
export const SERVER_VERSION = "1.0.0";
