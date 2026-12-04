/**
 * Permission normalisation and per-user visibility (department isolation),
 * exercised against a throwaway SQLite file.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "crm-scope-"));
process.env.DATABASE_PATH = path.join(dir, "test.sqlite");

const db = await import("../db/index.js");
const auth = await import("./index.js");
const { visibilityFor } = await import("./scope.js");
type User = import("./index.js").User;

const now = new Date().toISOString();

function user(partial: Partial<User>): User {
  return {
    id: 99, email: "u@example.com", name: null, avatar_url: null, provider: "password",
    role: "viewer", custom_role_id: null, status: "approved", created_at: now, approved_at: now,
    ...partial,
  };
}

before(() => {
  db.getDb();
  for (const g of [1, 2]) {
    db.run("INSERT INTO product_groups (id, name, raw, synced_at) VALUES (?, ?, '{}', ?)", [g, `G${g}`, now]);
  }
  db.run("INSERT INTO products (id, name, product_group_id, raw, synced_at) VALUES (10, 'Light', 1, '{}', ?)", [now]);
  db.run("INSERT INTO products (id, name, product_group_id, raw, synced_at) VALUES (20, 'Speaker', 2, '{}', ?)", [now]);
  // 100: order with a G1 product · 200: order with a G2 product
  // 300: order without items · 400: quotation with a G1 product
  for (const [id, state] of [[100, 3], [200, 3], [300, 3], [400, 2]]) {
    db.run(
      `INSERT INTO opportunities (id, state, is_work_order, first_seen_at, last_seen_at, raw, synced_at)
       VALUES (?, ?, ?, ?, ?, '{}', ?)`,
      [id, state, state === 3 ? 1 : 0, now, now, now],
    );
  }
  let itemId = 1;
  for (const [opp, product, group] of [[100, 10, 1], [200, 20, 2], [400, 10, 1]]) {
    db.run(
      `INSERT INTO opportunity_items (id, opportunity_id, item_type, product_id, product_group_id, raw, synced_at)
       VALUES (?, ?, 'Product', ?, ?, '{}', ?)`,
      [itemId++, opp, product, group, now],
    );
  }
  db.run("INSERT INTO custom_roles (id, name, permissions, created_at, updated_at) VALUES (1, 'Lighting', ?, ?, ?)",
    [JSON.stringify({ productGroupIds: [1] }), now, now]);
  db.run("INSERT INTO custom_roles (id, name, permissions, created_at, updated_at) VALUES (2, 'Empty', ?, ?, ?)",
    [JSON.stringify({ productGroupIds: [], valueVisibility: true }), now, now]);
});

after(() => {
  db.closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("normalizeGroupIds", () => {
  test("empty, missing and invalid lists mean all groups", () => {
    assert.equal(auth.normalizeGroupIds([]), null);
    assert.equal(auth.normalizeGroupIds(null), null);
    assert.equal(auth.normalizeGroupIds(undefined), null);
    assert.equal(auth.normalizeGroupIds("1,2"), null);
    assert.equal(auth.normalizeGroupIds([0, -1, "x"]), null);
  });
  test("keeps distinct positive integer ids", () => {
    assert.deepEqual(auth.normalizeGroupIds([1, "2", 2, 0]), [1, 2]);
  });
});

describe("parsePermissions / normalizeStoredRoles", () => {
  test("stored [] is read back as null (all groups)", () => {
    assert.equal(auth.parsePermissions(JSON.stringify({ productGroupIds: [] }))?.productGroupIds, null);
    assert.equal(auth.parsePermissions("not json"), null);
  });
  test("rewrites stored roles into the normalised shape", () => {
    auth.normalizeStoredRoles();
    const row = db.get<{ permissions: string }>("SELECT permissions FROM custom_roles WHERE id = 2");
    assert.deepEqual(JSON.parse(row!.permissions), {
      valueVisibility: true, quotationVisibility: false, productGroupIds: null, manageRules: false,
      salesAccess: false, // roles saved before the Sales module default to no access
    });
  });
});

describe("visibilityFor", () => {
  test("super admin sees everything", () => {
    const v = visibilityFor(user({ role: "super_admin" }));
    assert.equal(v.unrestricted, true);
    for (const id of [100, 200, 300]) assert.equal(v.canSee({ id, state: 3 }), true);
    assert.equal(v.canSee({ id: 400, state: 2 }), true);
  });

  test("department role sees only orders containing its groups' products", () => {
    const v = visibilityFor(user({ custom_role_id: 1 }));
    assert.equal(v.unrestricted, false);
    assert.equal(v.canSee({ id: 100, state: 3 }), true);
    assert.equal(v.canSee({ id: 200, state: 3 }), false, "other department");
    assert.equal(v.canSee({ id: 300, state: 3 }), false, "no items: cannot be attributed");
    assert.equal(v.canSee({ id: 400, state: 2 }), false, "quotations hidden without permission");
  });

  test("an empty group list means all groups, not none", () => {
    const v = visibilityFor(user({ custom_role_id: 2 }));
    for (const id of [100, 200, 300]) assert.equal(v.canSee({ id, state: 3 }), true);
    assert.equal(v.groups, null);
  });

  test("line items from other groups are hidden; text and headings stay", () => {
    const v = visibilityFor(user({ custom_role_id: 1 }));
    assert.equal(v.itemVisible({ item_type: "Product", product_id: 10 }, 1), true);
    assert.equal(v.itemVisible({ item_type: "Product", product_id: 20 }, 2), false);
    assert.equal(v.itemVisible({ item_type: "Text", product_id: null }, null), true);
    assert.equal(v.itemVisible({ item_type: "Product", product_id: 20, is_group: 1 }, 2), true);
  });
});
