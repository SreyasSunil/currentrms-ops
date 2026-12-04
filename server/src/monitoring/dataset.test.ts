/**
 * Regression: the after-sync rule evaluation calls loadDataset without
 * `allowedProductGroups`. That was treated as an empty allow-list, so the
 * dataset held no jobs and every rule's stored matches were wiped.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "crm-dataset-"));
process.env.DATABASE_PATH = path.join(dir, "test.sqlite");

const db = await import("../db/index.js");
const { loadDataset } = await import("./rules.js");

const now = new Date().toISOString();
for (const [id, state] of [[1, 3], [2, 2]] as const) {
  db.run(
    `INSERT INTO opportunities (id, state, is_work_order, first_seen_at, last_seen_at, raw, synced_at)
     VALUES (?, ?, ?, ?, ?, '{}', ?)`,
    [id, state, state === 3 ? 1 : 0, now, now, now],
  );
}

after(() => {
  db.closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("omitted allowedProductGroups means every group (all jobs present)", () => {
  assert.equal(loadDataset({ timeZone: "UTC" }).rows.length, 2);
});

test("null allowedProductGroups also means every group", () => {
  assert.equal(loadDataset({ timeZone: "UTC", allowedProductGroups: null }).rows.length, 2);
});

test("an explicit empty allow-list still hides jobs without allowed lines", () => {
  assert.equal(loadDataset({ timeZone: "UTC", allowedProductGroups: [] }).rows.length, 0);
});
