import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildItemTree, countProducts } from "./itemTree.js";

const item = (o: Record<string, unknown>) => ({
  id: 1, item_id: null, item_type: null, name: null,
  product_id: null, product_group_id: null, ...o,
});

describe("buildItemTree", () => {
  it("nests products under their Title groups by path", () => {
    const tree = buildItemTree([
      item({ id: 1, name: "Video", path: "0001" }),
      item({ id: 2, name: "Projector", path: "0001-0001", item_type: "Product", product_id: 5, product_group_id: 5, product_group_name: "Video", charge_total: 100 }),
      item({ id: 3, name: "Lens", path: "0001-0002", item_type: "Product", product_id: 6, product_group_id: 5, product_group_name: "Video", charge_total: 50 }),
      item({ id: 4, name: "Lighting", path: "0002" }),
      item({ id: 5, name: "Fixture", path: "0002-0001" }),
      item({ id: 6, name: "LED wash", path: "0002-0001-0001", item_type: "Product", product_id: 7, product_group_id: 4, product_group_name: "Lighting", charge_total: 25 }),
    ]);
    assert.equal(tree.tree.length, 2);
    assert.equal(tree.tree[0].title, "Video");
    assert.equal(tree.tree[0].products.length, 2);
    assert.equal(tree.tree[1].title, "Lighting");
    assert.equal(tree.tree[1].children.length, 1);
    assert.equal(tree.tree[1].children[0].title, "Fixture");
    assert.equal(tree.tree[1].children[0].products.length, 1);
    assert.equal(countProducts(tree.tree), 3);
  });

  it("rolls products up by Product Group, independent of title nesting", () => {
    const tree = buildItemTree([
      item({ id: 1, name: "Video", path: "0001" }),
      item({ id: 2, name: "Projector", path: "0001-0001", item_type: "Product", product_id: 5, product_group_id: 5, product_group_name: "Video", charge_total: 100 }),
      item({ id: 3, name: "Desk", path: "0002" }),
      item({ id: 4, name: "Laptop", path: "0002-0001", item_type: "Product", product_id: 8, product_group_id: 9, product_group_name: "IT", charge_total: 75, titleGroup: "Desk" }),
    ]);
    const names = tree.byProductGroup.map((g) => g.name);
    assert.deepEqual(names, ["IT", "Video"]);
    const it = tree.byProductGroup.find((g) => g.name === "IT");
    assert.equal(it?.products.length, 1);
    assert.equal(it?.chargeTotal, 75);
    assert.equal(it?.products[0].titleGroup, "Desk");
  });

  it("keeps TextItem lines as notes, never as products", () => {
    const tree = buildItemTree([
      item({ id: 1, name: "Misc", path: "0001" }),
      item({ id: 2, name: "Crew note", path: "0001-0001", item_type: "TextItem", product_id: 1, product_group_id: null }),
    ]);
    assert.equal(tree.totals.products, 0);
    assert.equal(tree.totals.notes, 1);
    // Text lines are surfaced separately rather than silently dropped.
    assert.equal(tree.byProductGroup.length, 1);
    assert.equal(tree.byProductGroup[0].name, "Text items");
    assert.equal(tree.byProductGroup[0].products.length, 1);
  });

  it("handles unparented products without losing them", () => {
    const tree = buildItemTree([
      item({ id: 1, name: "Loose item", path: "0007-0001", item_type: "Product", product_id: 3, product_group_id: 15, product_group_name: "Misc" }),
    ]);
    assert.equal(tree.totals.products, 1);
    assert.equal(tree.tree[0].title, "Other items");
  });

  it("reports empty input honestly", () => {
    const tree = buildItemTree([]);
    assert.deepEqual(tree.tree, []);
    assert.deepEqual(tree.byProductGroup, []);
    assert.equal(tree.totals.products, 0);
  });
});
