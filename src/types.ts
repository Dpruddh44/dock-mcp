/**
 * DockMCP — Shared Types
 * =======================
 */

// ---------------------------------------------------------------------------
// Tool Results
// ---------------------------------------------------------------------------

/** Standard shape returned by all tool handlers to the MCP protocol */
export interface ToolResult {
  content: ToolContent[];
  isError?: boolean;
}

export type ToolContent =
  | { type: "text"; text: string }
  | { type: "resource"; resource: { uri: string; mimeType: string; text: string } };

// ---------------------------------------------------------------------------
// Fetch Results
// ---------------------------------------------------------------------------

export interface FetchedFile {
  /** Absolute path on disk where the file was saved */
  filePath: string;
  /** Number of bytes written */
  sizeBytes: number;
  /** Source URL from which the file was downloaded */
  sourceUrl: string;
}

// ---------------------------------------------------------------------------
// Protein Metadata (from RCSB Data API)
// ---------------------------------------------------------------------------

export interface ProteinMetadata {
  pdbId: string;
  title: string;
  experimentalMethod: string;
  resolution: number | null;
  releaseDate: string;
  polymerEntityCount: number;
  molecularWeight: number | null;
}

// ---------------------------------------------------------------------------
// Ligand Info
// ---------------------------------------------------------------------------

export interface LigandInfo {
  name: string;
  identifier: string;
  identifierType: "name" | "smiles" | "cid";
  molecularFormula: string | null;
  molecularWeight: number | null;
  canonicalSmiles: string | null;
}

// ---------------------------------------------------------------------------
// Error types
// ---------------------------------------------------------------------------

export class DockMCPError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly details?: string
  ) {
    super(message);
    this.name = "DockMCPError";
  }
}
