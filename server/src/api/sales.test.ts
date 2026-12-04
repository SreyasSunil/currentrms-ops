/** Sales module: reporting periods and who may open it. */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "crm-sales-"));
process.env.DATABASE_PATH = path.join(dir, "test.sqlite");

const db = await import("../db/index.js");
const { salesRange } = await import("./sales.js");
const { canSeeSales } = await import("../auth/index.js");
type User = import("../auth/index.js").User;

const now = new Date().toISOString();
function role(id: number, perms: Record<string, unknown>) {
  db.run("INSERT INTO custom_roles (id, name, description, permissions, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, ?)",
    [id, `Role ${id}`, JSON.stringify(perms), now, now]);
}
const user = (over: Partial<User>): User => ({
  id: 99, email: "u@example.com", name: null, avatar_url: null, provider: "password",
  role: "viewer", custom_role_id: null, status: "approved", created_at: now, approved_at: now,
  ...over,
} as User);

after(() => { db.closeDb(); fs.rmSync(dir, { recursive: true, force: true }); });

describe("salesRange", () => {
  const today = "2026-12-04";
  test("this year / last year", () => {
    assert.deepEqual(salesRange("this_year", today), { from: "2026-01-01", to: "2026-12-31" });
    assert.deepEqual(salesRange("last_year", today), { from: "2025-01-01", to: "2025-12-31" });
  });
  test("this month and last month (across a year boundary)", () => {
    assert.deepEqual(salesRange("this_month", today), { from: "2026-12-01", to: "2026-12-31" });
    assert.deepEqual(salesRange("last_month", "2026-01-15"), { from: "2025-12-01", to: "2025-12-31" });
  });
  test("this quarter", () => {
    assert.deepEqual(salesRange("this_quarter", today), { from: "2026-10-01", to: "2026-12-31" });
    assert.deepEqual(salesRange("this_quarter", "2026-02-10"), { from: "2026-01-01", to: "2026-03-31" });
  });
  test("last 12 months ends today", () => {
    assert.deepEqual(salesRange("last_12_months", today), { from: "2025-12-05", to: "2026-12-04" });
  });
  test("all time is open-ended; custom ignores malformed days", () => {
    assert.deepEqual(salesRange("all", today), { from: null, to: null });
    assert.deepEqual(salesRange("custom", today, "2026-03-01", "oops"), { from: "2026-03-01", to: null });
  });
});

describe("canSeeSales", () => {
  test("super admin always; plain viewer never; signed-out never", () => {
    assert.equal(canSeeSales(user({ role: "super_admin" })), true);
    assert.equal(canSeeSales(user({ role: "viewer" })), false);
    assert.equal(canSeeSales(null), false);
  });
  test("a custom role needs both Sales module and value visibility", () => {
    role(1, { valueVisibility: true, quotationVisibility: true, productGroupIds: null, manageRules: false, salesAccess: true });
    role(2, { valueVisibility: false, quotationVisibility: true, productGroupIds: null, manageRules: false, salesAccess: true });
    role(3, { valueVisibility: true, quotationVisibility: true, productGroupIds: null, manageRules: false, salesAccess: false });
    role(4, { valueVisibility: true, quotationVisibility: true, productGroupIds: null, manageRules: false }); // stored before the flag existed
    assert.equal(canSeeSales(user({ custom_role_id: 1 })), true);
    assert.equal(canSeeSales(user({ custom_role_id: 2 })), false, "sales without values must not leak figures");
    assert.equal(canSeeSales(user({ custom_role_id: 3 })), false);
    assert.equal(canSeeSales(user({ custom_role_id: 4 })), false, "older roles default to no sales access");
  });
});
