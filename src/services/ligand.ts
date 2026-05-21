/**
 * DockMCP — Ligand Service
 * =========================
 * Fetches ligand structures and properties from PubChem PUG REST API.
 *
 * Key API patterns:
 *   By Name:   https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/name/{name}/record/SDF
 *   By SMILES: https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/smiles/{smiles}/record/SDF
 *   By CID:    https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/cid/{cid}/record/SDF
 *   3D coords: append ?record_type=3d
 *   Properties: .../property/MolecularFormula,MolecularWeight,CanonicalSMILES/JSON
 */

import { join } from "node:path";
import {
  PUBCHEM_BASE_URL,
  LIGANDS_DIR,
  SMILES_REGEX,
  PUBCHEM_MIN_REQUEST_INTERVAL_MS,
} from "../constants.js";
import type { FetchedFile, LigandInfo } from "../types.js";
import { DockMCPError } from "../types.js";
import {
  fetchWithRetry,
  writeFileSafe,
  formatBytes,
  log,
  logError,
  sleep,
} from "../utils.js";

// Track last PubChem request time for rate-limiting
let lastPubChemRequest = 0;

async function rateLimitedFetch(url: string): Promise<Response> {
  const now = Date.now();
  const elapsed = now - lastPubChemRequest;
  if (elapsed < PUBCHEM_MIN_REQUEST_INTERVAL_MS) {
    await sleep(PUBCHEM_MIN_REQUEST_INTERVAL_MS - elapsed);
  }
  lastPubChemRequest = Date.now();
  return fetchWithRetry(url);
}

// ---------------------------------------------------------------------------
// Identifier Detection
// ---------------------------------------------------------------------------

type IdentifierType = "name" | "smiles" | "cid";

function detectIdentifierType(identifier: string): IdentifierType {
  // Pure numeric → CID
  if (/^\d+$/.test(identifier.trim())) {
    return "cid";
  }
  // Contains SMILES-specific characters (=, #, @, [, ], /, \) → likely SMILES
  if (/[=#@\[\]\\\/]/.test(identifier) && SMILES_REGEX.test(identifier.trim())) {
    return "smiles";
  }
  // Otherwise treat as compound name
  return "name";
}

function buildPubChemUrl(
  identifier: string,
  idType: IdentifierType,
  endpoint: string
): string {
  const encoded = encodeURIComponent(identifier.trim());
  return `${PUBCHEM_BASE_URL}/${idType}/${encoded}/${endpoint}`;
}

// ---------------------------------------------------------------------------
// Sanitize filename
// ---------------------------------------------------------------------------

function sanitizeFilename(name: string): string {
  return name
    .replace(/[^a-zA-Z0-9_\-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 80) || "ligand";
}

// ---------------------------------------------------------------------------
// Fetch Ligand SDF
// ---------------------------------------------------------------------------

/**
 * Download a ligand structure from PubChem in SDF format.
 *
 * @param identifier - Compound name ("celecoxib"), SMILES string, or PubChem CID
 * @param use3D      - If true, request 3D coordinates (recommended for docking)
 */
export async function fetchLigandStructure(
  identifier: string,
  use3D: boolean = true
): Promise<FetchedFile & { identifierType: IdentifierType }> {
  if (!identifier || !identifier.trim()) {
    throw new DockMCPError(
      "Ligand identifier cannot be empty. Provide a compound name (e.g., 'celecoxib'), SMILES string, or PubChem CID.",
      "EMPTY_IDENTIFIER"
    );
  }

  const idType = detectIdentifierType(identifier);
  const recordSuffix = use3D ? "record/SDF?record_type=3d" : "record/SDF";
  const url = buildPubChemUrl(identifier, idType, recordSuffix);
  const safeName = sanitizeFilename(
    idType === "smiles" ? `smiles_${identifier.slice(0, 30)}` : identifier
  );
  const filePath = join(LIGANDS_DIR, `${safeName}.sdf`);

  log(`Fetching ligand: "${identifier}" (detected as ${idType}) from PubChem`);
  log(`URL: ${url}`);

  try {
    const response = await rateLimitedFetch(url);
    const content = await response.text();

    // SDF files should contain at least a molecule block delimiter
    if (!content.includes("$$$$") && !content.includes("V2000") && !content.includes("V3000")) {
      throw new DockMCPError(
        `Downloaded file for "${identifier}" doesn't appear to be a valid SDF file.`,
        "INVALID_SDF_CONTENT",
        `Content preview: ${content.slice(0, 300)}`
      );
    }

    const sizeBytes = await writeFileSafe(filePath, content);
    log(`Saved ${safeName}.sdf (${formatBytes(sizeBytes)}) to ${filePath}`);

    return { filePath, sizeBytes, sourceUrl: url, identifierType: idType };
  } catch (err) {
    if (err instanceof DockMCPError) throw err;

    const message = err instanceof Error ? err.message : String(err);

    // Build helpful error message based on identifier type
    let troubleshooting = "";
    switch (idType) {
      case "name":
        troubleshooting =
          `• Check spelling of compound name: "${identifier}"\n` +
          `• Try searching PubChem: https://pubchem.ncbi.nlm.nih.gov/#query=${encodeURIComponent(identifier)}\n` +
          `• Try using the canonical name or PubChem CID instead`;
        break;
      case "smiles":
        troubleshooting =
          `• Verify the SMILES string is valid: "${identifier}"\n` +
          `• Common issues: unmatched brackets, invalid atom symbols\n` +
          `• Try using the compound name or CID instead`;
        break;
      case "cid":
        troubleshooting =
          `• Verify CID ${identifier} exists at https://pubchem.ncbi.nlm.nih.gov/compound/${identifier}\n` +
          `• 3D conformers may not be available for all compounds — try with use3D=false`;
        break;
    }

    throw new DockMCPError(
      `Failed to fetch ligand "${identifier}" from PubChem.`,
      "FETCH_LIGAND_FAILED",
      `${message}\n\nTroubleshooting:\n${troubleshooting}`
    );
  }
}

// ---------------------------------------------------------------------------
// Fetch Ligand Properties
// ---------------------------------------------------------------------------

/**
 * Fetch key molecular properties for a compound from PubChem.
 */
export async function fetchLigandProperties(
  identifier: string
): Promise<LigandInfo> {
  const idType = detectIdentifierType(identifier);
  const propsUrl = buildPubChemUrl(
    identifier,
    idType,
    "property/MolecularFormula,MolecularWeight,CanonicalSMILES,IUPACName/JSON"
  );

  log(`Fetching properties for: "${identifier}"`);

  try {
    const response = await rateLimitedFetch(propsUrl);
    const data = (await response.json()) as Record<string, any>;

    const props = data?.PropertyTable?.Properties?.[0] ?? {};

    return {
      name: props.IUPACName ?? identifier,
      identifier: identifier.trim(),
      identifierType: idType,
      molecularFormula: props.MolecularFormula ?? null,
      molecularWeight: props.MolecularWeight ?? null,
      canonicalSmiles: props.CanonicalSMILES ?? props.ConnectivitySMILES ?? null,
    };
  } catch (err) {
    logError(`Failed to fetch properties for "${identifier}"`, err);
    // Return partial info rather than failing
    return {
      name: identifier,
      identifier: identifier.trim(),
      identifierType: idType,
      molecularFormula: null,
      molecularWeight: null,
      canonicalSmiles: null,
    };
  }
}
