/**
 * scripts.ts — Script vault database module.
 *
 * Manages versioned, provenance-aware script artifacts with metadata.
 */
import { getDbInstance } from "./core";
import { logger } from "@omniroute/open-sse/utils/logger.ts";
import { sanitizeErrorMessage } from "@omniroute/open-sse/utils/error.ts";
import { z } from "zod";
import { createHash } from "crypto";

const log = logger("SCRIPTS_DB");

export interface Script {
  id: string;
  name: string;
  version: string;
  description: string;
  scriptContent: string;
  hash: string;
  metadata: string; // JSON string
  createdAt: string;
  updatedAt: string;
  createdBy: string; // API key ID or user identifier
  tags: string; // Comma-separated tags
  status: "active" | "deprecated" | "archived";
  installCount: number;
}

export interface ScriptSearchOptions {
  query?: string;
  tags?: string[];
  status?: "active" | "deprecated" | "archived";
  limit?: number;
  offset?: number;
}

/** Raw row shape from the script_vault table (snake_case columns). */
interface ScriptRow {
  id: string;
  name: string;
  version: string;
  description: string | null;
  script_content: string;
  hash: string;
  metadata: string | null;
  created_at: string;
  updated_at: string;
  created_by: string;
  tags: string | null;
  status: Script["status"];
  install_count: number;
}

/**
 * Map a snake_case DB row to the camelCase `Script` interface. The table
 * columns are snake_case; casting raw rows with `as Script` silently yielded
 * `undefined` for scriptContent/createdBy/installCount/createdAt/updatedAt.
 */
function mapScriptRow(row: ScriptRow | null | undefined): Script | null {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    description: row.description ?? "",
    scriptContent: row.script_content,
    hash: row.hash,
    metadata: row.metadata ?? "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    createdBy: row.created_by,
    tags: row.tags ?? "",
    status: row.status,
    installCount: row.install_count,
  };
}

/** camelCase Script field → script_vault column name (for dynamic UPDATE). */
const SCRIPT_COLUMN_BY_FIELD: Record<string, string> = {
  name: "name",
  version: "version",
  description: "description",
  scriptContent: "script_content",
  hash: "hash",
  metadata: "metadata",
  tags: "tags",
  status: "status",
  installCount: "install_count",
};

/** Columns that must never be set through updateScript(). */
const SCRIPT_NON_UPDATABLE_FIELDS = new Set(["id", "createdAt", "updatedAt", "createdBy"]);

const ScriptCreateSchema = z.object({
  // Optional: createScript() generates a UUID when absent (the import path
  // never passes one). Requiring it here made every id-less createScript()
  // call throw a ZodError before the generation line could run.
  id: z.string().min(1).optional(),
  name: z.string().min(1).max(100),
  version: z.string().min(1).max(20),
  description: z.string().max(500),
  scriptContent: z.string().min(1),
  hash: z.string().min(1).max(128), // SHA-256 hash
  metadata: z.string().max(10000), // JSON string
  createdBy: z.string().min(1).max(100),
  tags: z.string().max(200), // Comma-separated tags
  status: z.enum(["active", "deprecated", "archived"]).default("active"),
  installCount: z.number().int().nonnegative().default(0),
});

/**
 * Initialize the script vault schema if it doesn't exist (called at startup)
 */
export function initializeScriptVaultSchema(): void {
  const db = getDbInstance();

  try {
    // Create scripts table with all required fields
    db.exec(`
      CREATE TABLE IF NOT EXISTS script_vault (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        version TEXT NOT NULL,
        description TEXT,
        script_content TEXT NOT NULL,
        hash TEXT NOT NULL,
        metadata TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        created_by TEXT NOT NULL,
        tags TEXT DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        install_count INTEGER NOT NULL DEFAULT 0,
        UNIQUE(name, version)
      )
    `);

    // Create indexes for performance
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_script_vault_name ON script_vault(name);
      CREATE INDEX IF NOT EXISTS idx_script_vault_created_by ON script_vault(created_by);
      CREATE INDEX IF NOT EXISTS idx_script_vault_status ON script_vault(status);
      CREATE INDEX IF NOT EXISTS idx_script_vault_tags ON script_vault(tags);
      CREATE INDEX IF NOT EXISTS idx_script_vault_updated_at ON script_vault(updated_at);
    `);

    log.info("Script vault schema initialized successfully");
  } catch (error) {
    const errorMessage = sanitizeErrorMessage(error);
    log.error("Failed to initialize script vault schema", { error: errorMessage });
    throw error;
  }
}

/**
 * Create a new script in the vault
 */
export async function createScript(
  script: Omit<Script, "id" | "createdAt" | "updatedAt"> & { id?: string }
): Promise<Script> {
  const db = getDbInstance();

  try {
    const parsed = ScriptCreateSchema.parse(script);

    const id = script.id || crypto.randomUUID();
    const now = new Date().toISOString();

    // ON CONFLICT DO NOTHING returns no row, so .get() would throw "statement
    // does not return data" — use .run() and detect the conflict via changes.
    const insertResult = db
      .prepare(
        `
      INSERT INTO script_vault (
        id, name, version, description, script_content, hash, metadata, 
        created_by, tags, status, install_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(name, version) DO NOTHING
    `
      )
      .run(
        id,
        parsed.name,
        parsed.version,
        parsed.description,
        parsed.scriptContent,
        parsed.hash,
        parsed.metadata,
        parsed.createdBy,
        parsed.tags,
        parsed.status,
        parsed.installCount,
        now,
        now
      );

    if (insertResult.changes === 0) {
      throw new Error(`Script '${parsed.name}' version '${parsed.version}' already exists`);
    }

    const result = db
      .prepare(
        `
      SELECT * FROM script_vault 
      WHERE id = ?
    `
      )
      .get(id) as ScriptRow | undefined;

    return mapScriptRow(result)!;
  } catch (error) {
    log.error("Failed to create script:", { error: sanitizeErrorMessage(error) });
    throw error;
  }
}

/**
 * Get a script by ID
 */
export async function getScript(id: string): Promise<Script | null> {
  const db = getDbInstance();

  try {
    const result = db
      .prepare(
        `
      SELECT * FROM script_vault WHERE id = ?
    `
      )
      .get(id) as ScriptRow | undefined;

    return mapScriptRow(result);
  } catch (error) {
    log.error("Failed to retrieve script:", { error: sanitizeErrorMessage(error) });
    throw error;
  }
}

/**
 * Get a script by name and version
 */
export async function getScriptByVersion(name: string, version: string): Promise<Script | null> {
  const db = getDbInstance();

  try {
    const result = db
      .prepare(
        `
      SELECT * FROM script_vault WHERE name = ? AND version = ?
    `
      )
      .get(name, version) as ScriptRow | undefined;

    return mapScriptRow(result);
  } catch (error) {
    log.error("Failed to retrieve script:", { error: sanitizeErrorMessage(error) });
    throw error;
  }
}

/**
 * List scripts with filtering and pagination
 */
export async function listScripts(
  options: ScriptSearchOptions = {}
): Promise<{ scripts: Script[]; total: number }> {
  const db = getDbInstance();

  try {
    const whereConditions: string[] = [];
    const params: any[] = [];

    if (options.query) {
      whereConditions.push("(name LIKE ? OR description LIKE ? OR metadata LIKE ?)");
      params.push(`%${options.query}%`, `%${options.query}%`, `%${options.query}%`);
    }

    if (options.tags?.length) {
      const tagsParam = options.tags.join(",");
      whereConditions.push(`tags LIKE ?`);
      params.push(`%${tagsParam}%`);
    }

    if (options.status) {
      whereConditions.push("status = ?");
      params.push(options.status);
    }

    const whereClause = whereConditions.length ? `WHERE ${whereConditions.join(" AND ")}` : "";

    const countQuery = `
      SELECT COUNT(*) as count FROM script_vault ${whereClause}
    `;

    const countResult = db.prepare(countQuery).get(...params);
    const total = (countResult as any).count;

    const limit = options.limit || 20;
    const offset = options.offset || 0;

    const listQuery = `
      SELECT * FROM script_vault ${whereClause}
      ORDER BY updated_at DESC
      LIMIT ? OFFSET ?
    `;

    const rows = db.prepare(listQuery).all(...params, limit, offset) as ScriptRow[];

    const scripts = rows.map((row) => mapScriptRow(row)!);

    return { scripts, total };
  } catch (error) {
    log.error("Failed to list scripts:", { error: sanitizeErrorMessage(error) });
    throw error;
  }
}

/**
 * Search scripts by query
 */
export async function searchScripts(query: string, limit: number = 20): Promise<Script[]> {
  const db = getDbInstance();

  try {
    const rows = db
      .prepare(
        `
      SELECT * FROM script_vault
      WHERE name LIKE ? OR description LIKE ? OR metadata LIKE ?
      ORDER BY updated_at DESC
      LIMIT ?
    `
      )
      .all(`%${query}%`, `%${query}%`, `%${query}%`, limit) as ScriptRow[];

    return rows.map((row) => mapScriptRow(row)!);
  } catch (error) {
    log.error("Failed to search scripts:", { error: sanitizeErrorMessage(error) });
    throw error;
  }
}

/**
 * Update a script's metadata
 */
export async function updateScript(
  id: string,
  updates: Partial<Omit<Script, "id" | "createdAt" | "updatedAt" | "createdBy">>
): Promise<Script | null> {
  const db = getDbInstance();

  try {
    const now = new Date().toISOString();

    // Prepare SET clause dynamically. camelCase field names must be mapped
    // to their snake_case columns — raw camelCase keys produced
    // `SET scriptContent = ?` → SQLite "no such column" errors.
    const entries = Object.entries(updates).filter(
      ([key, value]) =>
        value !== undefined &&
        !SCRIPT_NON_UPDATABLE_FIELDS.has(key) &&
        key in SCRIPT_COLUMN_BY_FIELD
    );

    if (entries.length === 0) {
      return await getScript(id);
    }

    const setClauses = entries.map(([key]) => `${SCRIPT_COLUMN_BY_FIELD[key]} = ?`);
    const updateValues = entries.map(([, value]) => value).concat(now, id);

    db.prepare(
      `
      UPDATE script_vault SET ${setClauses.join(", ")}, updated_at = ? WHERE id = ?
    `
    ).run(...updateValues);

    return await getScript(id);
  } catch (error) {
    log.error("Failed to update script:", { error: sanitizeErrorMessage(error) });
    throw error;
  }
}

/**
 * Delete a script by ID
 */
export async function deleteScript(id: string): Promise<boolean> {
  const db = getDbInstance();

  try {
    const result = db
      .prepare(
        `
      DELETE FROM script_vault WHERE id = ?
    `
      )
      .run(id);

    return result.changes > 0;
  } catch (error) {
    log.error("Failed to delete script:", { error: sanitizeErrorMessage(error) });
    throw error;
  }
}

/**
 * Increment script install count
 */
export async function incrementInstallCount(id: string): Promise<boolean> {
  const db = getDbInstance();

  try {
    const result = db
      .prepare(
        `
      UPDATE script_vault SET install_count = install_count + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') 
      WHERE id = ?
    `
      )
      .run(id);

    return result.changes > 0;
  } catch (error) {
    log.error("Failed to increment script install count:", { error: sanitizeErrorMessage(error) });
    throw error;
  }
}

/**
 * Calculate SHA256 hash of script content
 */
export function calculateScriptHash(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}
