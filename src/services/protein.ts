/**
 * DockMCP — Protein Service
 * ==========================
 * Fetches PDB structure files and metadata from RCSB PDB.
 *
 * Key API patterns:
 *   Structure: https://files.rcsb.org/download/{PDB_ID}.pdb
 *   Metadata:  https://data.rcsb.org/rest/v1/core/entry/{PDB_ID}
 */

import { join } from "node:path";
import {
  RCSB_DOWNLOAD_URL,
  RCSB_DATA_API_URL,
  PROTEINS_DIR,
  PDB_ID_REGEX,
} from "../constants.js";
import type { FetchedFile, ProteinMetadata } from "../types.js";
import { DockMCPError } from "../types.js";
import {
  fetchWithRetry,
  writeFileSafe,
  formatBytes,
  log,
  logError,
} from "../utils.js";

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function validatePdbId(pdbId: string): string {
  const normalized = pdbId.trim().toUpperCase();
  if (!PDB_ID_REGEX.test(normalized)) {
    throw new DockMCPError(
      `Invalid PDB ID: "${pdbId}". PDB IDs must be exactly 4 alphanumeric characters (e.g., "1CX2", "4HHB", "6LU7").`,
      "INVALID_PDB_ID",
      `Received: "${pdbId}" (${pdbId.length} chars)`
    );
  }
  return normalized;
}

// ---------------------------------------------------------------------------
// Fetch PDB Structure File
// ---------------------------------------------------------------------------

/**
 * Download a PDB structure file from RCSB and save it locally.
 *
 * @param pdbId - 4-character PDB identifier (e.g., "1CX2")
 * @returns File path & metadata about the downloaded file
 */
export async function fetchProteinStructure(
  pdbId: string
): Promise<FetchedFile> {
  const id = validatePdbId(pdbId);
  const url = `${RCSB_DOWNLOAD_URL}/${id}.pdb`;
  const filePath = join(PROTEINS_DIR, `${id}.pdb`);

  log(`Fetching protein structure: ${id} from ${url}`);

  try {
    const response = await fetchWithRetry(url);
    const content = await response.text();

    // Basic sanity check — PDB files should contain ATOM or HETATM records
    if (!content.includes("ATOM") && !content.includes("HETATM")) {
      throw new DockMCPError(
        `Downloaded file for ${id} doesn't appear to be a valid PDB file — no ATOM/HETATM records found.`,
        "INVALID_PDB_CONTENT",
        `File starts with: ${content.slice(0, 200)}`
      );
    }

    const sizeBytes = await writeFileSafe(filePath, content);
    log(`Saved ${id}.pdb (${formatBytes(sizeBytes)}) to ${filePath}`);

    return { filePath, sizeBytes, sourceUrl: url };
  } catch (err) {
    if (err instanceof DockMCPError) throw err;

    const message = err instanceof Error ? err.message : String(err);
    throw new DockMCPError(
      `Failed to fetch protein ${id} from RCSB PDB.`,
      "FETCH_PROTEIN_FAILED",
      `${message}\n\nTroubleshooting:\n` +
        `• Verify the PDB ID exists at https://www.rcsb.org/structure/${id}\n` +
        `• Check your internet connection\n` +
        `• RCSB may be temporarily down — try again in a few minutes`
    );
  }
}

// ---------------------------------------------------------------------------
// Fetch Protein Metadata
// ---------------------------------------------------------------------------

/**
 * Fetch metadata for a PDB entry (title, resolution, method, etc.)
 */
export async function fetchProteinMetadata(
  pdbId: string
): Promise<ProteinMetadata> {
  const id = validatePdbId(pdbId);
  const url = `${RCSB_DATA_API_URL}/${id}`;

  log(`Fetching metadata for: ${id}`);

  try {
    const response = await fetchWithRetry(url);
    const data = await response.json() as Record<string, any>;

    const entry = data.entry ?? {};
    const cell = data.cell ?? {};
    const exptl = Array.isArray(data.exptl) ? data.exptl[0] : {};
    const refine = Array.isArray(data.refine) ? data.refine[0] : {};
    const entityPoly = Array.isArray(data.polymer_entities)
      ? data.polymer_entities
      : [];

    return {
      pdbId: id,
      title: data.struct?.title ?? "Unknown",
      experimentalMethod: exptl?.method ?? "Unknown",
      resolution: refine?.ls_d_res_high ?? null,
      releaseDate: entry?.pdbx_revision_date ?? "Unknown",
      polymerEntityCount: entityPoly.length || 1,
      molecularWeight: null, // Available from polymer_entity endpoint if needed
    };
  } catch (err) {
    logError(`Failed to fetch metadata for ${id}`, err);
    // Return minimal metadata rather than failing entirely
    return {
      pdbId: id,
      title: "Metadata unavailable",
      experimentalMethod: "Unknown",
      resolution: null,
      releaseDate: "Unknown",
      polymerEntityCount: 0,
      molecularWeight: null,
    };
  }
}

// ---------------------------------------------------------------------------
// PDB Content Analysis
// ---------------------------------------------------------------------------

/** Quick structural analysis of a PDB file's content */
export function analyzePdbContent(content: string): {
  atomCount: number;
  hetatmCount: number;
  chainIds: string[];
  hasWater: boolean;
  hasLigands: boolean;
  residueTypes: Set<string>;
} {
  const lines = content.split("\n");
  let atomCount = 0;
  let hetatmCount = 0;
  const chainIds = new Set<string>();
  let hasWater = false;
  const residueTypes = new Set<string>();

  for (const line of lines) {
    if (line.startsWith("ATOM  ")) {
      atomCount++;
      const chainId = line[21];
      if (chainId && chainId.trim()) chainIds.add(chainId);
    } else if (line.startsWith("HETATM")) {
      hetatmCount++;
      const resName = line.substring(17, 20).trim();
      residueTypes.add(resName);
      if (resName === "HOH" || resName === "WAT") {
        hasWater = true;
      }
    }
  }

  // Ligands = HETATM records that aren't water
  const nonWaterHet = new Set(residueTypes);
  nonWaterHet.delete("HOH");
  nonWaterHet.delete("WAT");

  return {
    atomCount,
    hetatmCount,
    chainIds: [...chainIds].sort(),
    hasWater,
    hasLigands: nonWaterHet.size > 0,
    residueTypes,
  };
}
