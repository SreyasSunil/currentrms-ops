/**
 * When a routine sync may fetch only changed records, and when it must do a
 * full fetch. Getting this wrong silently skips data, so every branch is pinned.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "crm-incremental-"));
process.env.DATABASE_PATH = path.join(dir, "test.sqlite");
process.env.SYNC_FULL_SWEEP_HOURS = "24";

const db = await import("../db/index.js");
const { incrementalSince } = await import("./engine.js");

const NOW = Date.parse("2026-12-04T12:00:00.000Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

function reset() {
  db.run("DELETE FROM app_settings WHERE key LIKE 'sync_cursor_%' OR key LIKE 'sync_full_%'");
}

describe("incrementalSince", () => {
  after(() => {
    db.closeDb(); // Windows can't delete an open SQLite file
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("first run of an entity is a full fetch", () => {
    reset();
    assert.equal(incrementalSince("members", "recent", NOW), null);
  });

  test("after a recent full sweep, fetch changes since the cursor minus a 10 min overlap", () => {
    reset();
    db.setSetting("sync_full_members", hoursAgo(2));
    db.setSetting("sync_cursor_members", hoursAgo(1));
    assert.equal(incrementalSince("members", "recent", NOW), new Date(NOW - 3_600_000 - 10 * 60_000).toISOString());
  });

  test("a full sweep is due again after SYNC_FULL_SWEEP_HOURS", () => {
    reset();
    db.setSetting("sync_full_products", hoursAgo(25));
    db.setSetting("sync_cursor_products", hoursAgo(1));
    assert.equal(incrementalSince("products", "recent", NOW), null);
  });

  test("a cursor without any recorded full sweep still means a full fetch", () => {
    reset();
    db.setSetting("sync_cursor_opportunities", hoursAgo(1));
    assert.equal(incrementalSince("opportunities", "recent", NOW), null);
  });

  test("backfill is always a full fetch", () => {
    reset();
    db.setSetting("sync_full_opportunities", hoursAgo(1));
    db.setSetting("sync_cursor_opportunities", hoursAgo(1));
    assert.equal(incrementalSince("opportunities", "backfill", NOW), null);
  });

  test("entities without a verified change filter are always fetched in full", () => {
    reset();
    for (const e of ["product_groups", "projects", "activities", "opportunity_items"] as const) {
      db.setSetting(`sync_full_${e}`, hoursAgo(1));
      db.setSetting(`sync_cursor_${e}`, hoursAgo(1));
      assert.equal(incrementalSince(e, "recent", NOW), null, e);
    }
  });

  test("a corrupt cursor falls back to a full fetch", () => {
    reset();
    db.setSetting("sync_full_members", hoursAgo(1));
    db.setSetting("sync_cursor_members", "not a date");
    assert.equal(incrementalSince("members", "recent", NOW), null);
  });
});
