/**
 * SQLite access layer.
 *
 * Uses Node's built-in `node:sqlite` (available unflagged since Node 22.5) so
 * there is no native module to compile — the app runs straight after
 * `npm install` on Windows, macOS and Linux.
 *
 * A single connection is shared process-wide; Node's SQLite driver is
 * synchronous, so all access happens on the event loop and needs no pooling.
 * Writes are wrapped in transactions by callers that need atomicity.
 */
import { DatabaseSync, type StatementSync } from "node:sqlite";
import path from "node:path";
import { config, ensureDatabaseDir } from "../config.js";
import { SCHEMA_SQL } from "./schema.js";

export type SqlParam = string | number | bigint | null | Uint8Array;

let instance: DatabaseSync | null = null;

/**
 * `node:sqlite` rejects `undefined` and booleans. Normalise the common
 * JavaScript shapes we pass around so callers can write natural code.
 */
function normalise(value: unknown): SqlParam {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return value;
  }
  if (typeof value === "string" || typeof value === "bigint") return value;
  if (value instanceof Uint8Array) return value;
  // Objects / arrays are stored as JSON by callers; do it here as a safety net.
  return JSON.stringify(value);
}

function normaliseAll(params: readonly unknown[]): SqlParam[] {
  return params.map(normalise);
}

/** Open (or return) the process-wide database connection. */
export function getDb(): DatabaseSync {
  if (instance) return instance;
  ensureDatabaseDir();
  const db = new DatabaseSync(config.databasePath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  instance = db;
  // Always (re-)apply the idempotent schema: CREATE TABLE IF NOT EXISTS cannot
  // add new tables/columns to an existing database, and migrations are cheap.
  migrate(db);
  return db;
}

/** Apply the schema (idempotent — every statement is IF NOT EXISTS). */
export function migrate(db: DatabaseSync = getDb()): void {
  db.exec(SCHEMA_SQL);
  ensureColumns(db);
}

/**
 * Add columns introduced after a database was first created.
 *
 * `CREATE TABLE IF NOT EXISTS` cannot alter an existing table, so schema
 * additions are declared here as (table, column, DDL) and applied only when
 * the column is genuinely missing. Every entry must be safe to re-run.
 */
const COLUMN_ADDITIONS: ReadonlyArray<{ table: string; column: string; ddl: string }> = [
  {
    table: "opportunities",
    column: "items_fetched",
    ddl: "items_fetched INTEGER NOT NULL DEFAULT 0",
  },
  {
    table: "users",
    column: "password_hash",
    ddl: "password_hash TEXT",
  },
  {
    table: "products",
    column: "stock_method_name",
    ddl: "stock_method_name TEXT",
  },
  {
    table: "products",
    column: "stock_type_name",
    ddl: "stock_type_name TEXT",
  },
  {
    table: "products",
    column: "icon_url",
    ddl: "icon_url TEXT",
  },
  {
    table: "sync_runs",
    column: "total_pages",
    ddl: "total_pages INTEGER",
  },
  {
    table: "sync_runs",
    column: "total_records",
    ddl: "total_records INTEGER",
  },
  {
    table: "users",
    column: "custom_role_id",
    ddl: "custom_role_id INTEGER",
  },
  {
    table: "opportunities",
    column: "items_synced_at",
    ddl: "items_synced_at TEXT",
  },
  {
    table: "notifications",
    column: "opportunity_ids",
    ddl: "opportunity_ids TEXT",
  },
];

function ensureColumns(db: DatabaseSync): void {
  for (const { table, column, ddl } of COLUMN_ADDITIONS) {
    const cols = tableColumns(table, db);
    if (!cols.has(column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
      columnCache.delete(table);
    }
  }
}

/** Close and forget the shared connection (used by tests). */
export function closeDb(): void {
  if (instance) {
    try {
      instance.close();
    } catch {
      /* already closed */
    }
    instance = null;
  }
}

// ---------------------------------------------------------------------------
// Prepared-statement helpers
// ---------------------------------------------------------------------------

/** Run a statement, returning changes + last insert id. */
export function run(
  sql: string,
  params: readonly unknown[] = [],
  db: DatabaseSync = getDb(),
): { changes: number; lastInsertRowid: number | bigint } {
  const stmt = db.prepare(sql);
  const res = stmt.run(...normaliseAll(params));
  return { changes: Number(res.changes), lastInsertRowid: res.lastInsertRowid };
}

/** Fetch the first row, or undefined. */
export function get<T = Record<string, unknown>>(
  sql: string,
  params: readonly unknown[] = [],
  db: DatabaseSync = getDb(),
): T | undefined {
  const stmt = db.prepare(sql);
  const row = stmt.get(...normaliseAll(params));
  return row as T | undefined;
}

/** Fetch all rows. */
export function all<T = Record<string, unknown>>(
  sql: string,
  params: readonly unknown[] = [],
  db: DatabaseSync = getDb(),
): T[] {
  const stmt = db.prepare(sql);
  return stmt.all(...normaliseAll(params)) as T[];
}

/** Execute raw SQL (multiple statements allowed). */
export function exec(sql: string, db: DatabaseSync = getDb()): void {
  db.exec(sql);
}

/** Run `fn` inside a transaction; rolls back on any throw. */
export function transaction<T>(fn: () => T, db: DatabaseSync = getDb()): T {
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* transaction already aborted */
    }
    throw err;
  }
}

/**
 * Upsert a row from an object.
 *
 * Columns are taken from the intersection of `data` and the table's declared
 * columns, so a payload carrying extra API fields can never crash the sync.
 */
export function upsert(
  table: string,
  data: Record<string, unknown>,
  conflictColumn = "id",
  db: DatabaseSync = getDb(),
): void {
  const cols = tableColumns(table, db);
  const keys = Object.keys(data).filter((k) => cols.has(k));
  if (keys.length === 0) return;
  const placeholders = keys.map(() => "?").join(", ");
  const updates = keys
    .filter((k) => k !== conflictColumn)
    .map((k) => `${k} = excluded.${k}`)
    .join(", ");
  const sql =
    `INSERT INTO ${table} (${keys.join(", ")}) VALUES (${placeholders}) ` +
    (updates ? `ON CONFLICT(${conflictColumn}) DO UPDATE SET ${updates}` : "DO NOTHING");
  run(
    sql,
    keys.map((k) => data[k]),
    db,
  );
}

const columnCache = new Map<string, Set<string>>();

/** Column names for a table, cached per connection. */
export function tableColumns(table: string, db: DatabaseSync = getDb()): Set<string> {
  const cached = columnCache.get(table);
  if (cached) return cached;
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  const set = new Set(rows.map((r) => r.name));
  columnCache.set(table, set);
  return set;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export function getSetting(key: string): string | null {
  const row = get<{ value: string }>("SELECT value FROM app_settings WHERE key = ?", [key]);
  return row?.value ?? null;
}

export function setSetting(key: string, value: string): void {
  run(
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [key, value, new Date().toISOString()],
  );
}

export function getSettingJson<T>(key: string, fallback: T): T {
  const raw = getSetting(key);
  if (raw == null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export { path as _path };
