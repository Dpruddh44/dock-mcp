/**
 * DockMCP — Utilities
 * ====================
 * Logging (stderr only!), file helpers, HTTP fetch with retry.
 */

import { mkdir, writeFile, stat, access, constants } from "node:fs/promises";
import { dirname } from "node:path";
import { FETCH_TIMEOUT_MS, MAX_RETRIES, RETRY_DELAY_MS } from "./constants.js";

// ---------------------------------------------------------------------------
// Logging  — CRITICAL: never log to stdout, it's the MCP protocol channel
// ---------------------------------------------------------------------------

export function log(message: string): void {
  process.stderr.write(`[dockmcp] ${message}\n`);
}

export function logError(message: string, error?: unknown): void {
  const detail = error instanceof Error ? `: ${error.message}` : "";
  process.stderr.write(`[dockmcp:ERROR] ${message}${detail}\n`);
}

// ---------------------------------------------------------------------------
// File helpers
// ---------------------------------------------------------------------------

export async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/** Ensure a directory exists (recursive), return the path */
export async function ensureDir(dirPath: string): Promise<string> {
  await mkdir(dirPath, { recursive: true });
  return dirPath;
}

/** Write content to a file, creating parent dirs as needed. Returns byte size. */
export async function writeFileSafe(
  filePath: string,
  content: string
): Promise<number> {
  await ensureDir(dirname(filePath));
  await writeFile(filePath, content, "utf-8");
  const stats = await stat(filePath);
  return stats.size;
}

// ---------------------------------------------------------------------------
// HTTP fetch with timeout & retry
// ---------------------------------------------------------------------------

interface FetchOptions {
  /** Override default timeout */
  timeoutMs?: number;
  /** Override default max retries */
  maxRetries?: number;
  /** Expected response content type (for validation) */
  expectedContentType?: string;
}

/**
 * Fetch a URL with timeout, retries for transient errors, and validation.
 * Throws DockMCPError with actionable messages on failure.
 */
export async function fetchWithRetry(
  url: string,
  options: FetchOptions = {}
): Promise<Response> {
  const {
    timeoutMs = FETCH_TIMEOUT_MS,
    maxRetries = MAX_RETRIES,
  } = options;

  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      const response = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);

      // Non-retryable client errors
      if (response.status === 404) {
        throw new Error(
          `Resource not found (404). URL: ${url}\n` +
          `Check that the identifier is correct and the resource exists in the database.`
        );
      }

      if (response.status === 400) {
        const body = await response.text().catch(() => "");
        throw new Error(
          `Bad request (400) from ${url}\n` +
          `The server rejected the request. This usually means the identifier format is wrong.\n` +
          `Server response: ${body.slice(0, 500)}`
        );
      }

      // Retryable server errors
      if (response.status >= 500) {
        throw new Error(`Server error (${response.status}) from ${url}`);
      }

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} from ${url}`);
      }

      return response;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));

      // Don't retry client errors (4xx) or aborts
      if (
        lastError.message.includes("404") ||
        lastError.message.includes("400") ||
        lastError.name === "AbortError"
      ) {
        break;
      }

      if (attempt < maxRetries) {
        log(`Retry ${attempt + 1}/${maxRetries} for ${url}`);
        await sleep(RETRY_DELAY_MS * (attempt + 1));
      }
    }
  }

  throw lastError ?? new Error(`Failed to fetch ${url}`);
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Format file size for human display */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
