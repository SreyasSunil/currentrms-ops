/**
 * Back up the local database: `npm run backup -w server` (or the installed
 * daily task). Uses SQLite's VACUUM INTO, which writes a consistent, compact
 * copy even while the server is running and syncing. Keeps the newest
 * BACKUP_KEEP copies (default 3) in BACKUP_DIR (default <repo>/backups).
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "../config.js";

const dir = path.resolve(config.repoRoot, process.env.BACKUP_DIR || "backups");
const keep = Math.max(1, Number(process.env.BACKUP_KEEP) || 3);
fs.mkdirSync(dir, { recursive: true });

const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 16);
const target = path.join(dir, `currentrms-ops-${stamp}.sqlite`);
const started = Date.now();

const db = new DatabaseSync(config.databasePath, { readOnly: true });
db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
db.close();

const sizeMb = Math.round(fs.statSync(target).size / 1_048_576);
console.log(`[backup] ${target} (${sizeMb} MB) in ${Math.round((Date.now() - started) / 1000)} s`);

const old = fs.readdirSync(dir)
  .filter((f) => /^currentrms-ops-.*\.sqlite$/.test(f))
  .sort()
  .reverse()
  .slice(keep);
for (const f of old) {
  fs.rmSync(path.join(dir, f));
  console.log(`[backup] removed old backup ${f}`);
}
