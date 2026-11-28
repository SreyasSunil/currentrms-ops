import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { normaliseConditions, type Condition } from "./conditions.js";
import {
  contextFor,
  evaluateCondition,
  summarise,
  type EvalContext,
  type ItemRow,
  type OpportunityRow,
  type ProductInfo,
} from "./evaluate.js";

const TZ = "Europe/London";
/** A fixed "now" so `in_scope` scopes are deterministic: 2026-07-14. */
const NOW = new Date("2026-07-14T12:00:00.000Z");

function row(overrides: OpportunityRow = {}): OpportunityRow {
  return {
    id: 1,
    number: "OPP-1001",
    subject: "Summer wedding",
    description: null,
    state: 3,
    state_name: "Order",
    status: 20,
    status_name: "Active",
    member_id: 7,
    member_name: "Acme Events",
    project_id: null,
    project_name: null,
    venue_id: null,
    venue_name: null,
    owned_by: null,
    owner_name: null,
    store_id: null,
    is_work_order: 1,
    charge_total: 2500,
    chargeable_days: null,
    duration_minutes: null,
    tag_list: '["urgent","outdoor"]',
    starts_at: "2026-07-15T09:00:00.000Z",
    ends_at: "2026-07-17T17:00:00.000Z",
    items_fetched: 1,
    ...overrides,
  };
}

function ctx(
  overrides: Partial<Omit<EvalContext, "row">> & { row?: OpportunityRow } = {},
): EvalContext {
  const { row: r, ...rest } = overrides;
  return {
    row: r ?? row(),
    items: [],
    products: new Map<number, ProductInfo>(),
    timeZone: TZ,
    now: NOW,
    ...rest,
  };
}

function ev(condition: unknown, context: EvalContext = ctx()) {
  return evaluateCondition(normaliseConditions(condition), context);
}

function item(overrides: Partial<ItemRow> = {}): ItemRow {
  return {
    item_type: "Product",
    name: "LED Panel",
    product_id: 5,
    product_group_id: 2,
    ...overrides,
  };
}

describe("scalar field conditions", () => {
  it("matches a numeric equality", () => {
    assert.equal(ev({ type: "field", field: "state", op: "eq", value: 3 }).outcome, "matched");
    assert.equal(ev({ type: "field", field: "state", op: "eq", value: 2 }).outcome, "not_matched");
  });

  it("compares text case-insensitively", () => {
    assert.equal(
      ev({ type: "field", field: "member_name", op: "contains", value: "acme" }).outcome,
      "matched",
    );
    assert.equal(
      ev({ type: "field", field: "subject", op: "eq", value: "summer WEDDING" }).outcome,
      "matched",
    );
  });

  it("treats a missing text value as a definite non-match, not unavailable", () => {
    const c = ctx({ row: row({ project_name: null }) });
    assert.equal(
      ev({ type: "field", field: "project_name", op: "contains", value: "X" }, c).outcome,
      "not_matched",
    );
    assert.equal(
      ev({ type: "field", field: "project_name", op: "is_empty" }, c).outcome,
      "matched",
    );
  });

  it("reports unavailable when a numeric field is not populated", () => {
    const c = ctx({ row: row({ charge_total: null }) });
    const res = ev({ type: "field", field: "charge_total", op: "gt", value: 100 }, c);
    assert.equal(res.outcome, "unavailable");
    assert.match(res.reason ?? "", /not populated/);
  });

  it("still answers is_empty for an unpopulated number", () => {
    const c = ctx({ row: row({ charge_total: null }) });
    assert.equal(
      ev({ type: "field", field: "charge_total", op: "is_empty" }, c).outcome,
      "matched",
    );
  });

  it("reports unavailable when the column is absent from the row entirely", () => {
    const c = ctx({ row: { id: 1 } });
    const res = ev({ type: "field", field: "subject", op: "eq", value: "x" }, c);
    assert.equal(res.outcome, "unavailable");
    assert.match(res.reason ?? "", /not present/);
  });

  it("handles in / not_in", () => {
    assert.equal(
      ev({ type: "field", field: "state", op: "in", value: [1, 3] }).outcome,
      "matched",
    );
    assert.equal(
      ev({ type: "field", field: "state", op: "not_in", value: [1, 3] }).outcome,
      "not_matched",
    );
  });

  it("matches boolean work-order flags", () => {
    assert.equal(
      ev({ type: "field", field: "is_work_order", op: "eq", value: true }).outcome,
      "matched",
    );
    const c = ctx({ row: row({ is_work_order: 0 }) });
    assert.equal(
      ev({ type: "field", field: "is_work_order", op: "eq", value: true }, c).outcome,
      "not_matched",
    );
  });

  it("reads the JSON tag list", () => {
    assert.equal(
      ev({ type: "field", field: "tag_list", op: "contains", value: "URGENT" }).outcome,
      "matched",
    );
    assert.equal(
      ev({ type: "field", field: "tag_list", op: "contains", value: "indoors" }).outcome,
      "not_matched",
    );
  });

  it("reports unavailable for a corrupt tag list", () => {
    const c = ctx({ row: row({ tag_list: "{not json" }) });
    assert.equal(
      ev({ type: "field", field: "tag_list", op: "contains", value: "urgent" }, c).outcome,
      "unavailable",
    );
  });
});

describe("date conditions", () => {
  it("compares calendar days in the operating timezone", () => {
    // 2026-07-15T09:00Z is the 15th in London.
    assert.equal(
      ev({ type: "date", field: "starts_at", op: "on_or_before", value: "2026-07-15" }).outcome,
      "matched",
    );
    assert.equal(
      ev({ type: "date", field: "starts_at", op: "before", value: "2026-07-15" }).outcome,
      "not_matched",
    );
    assert.equal(
      ev({ type: "date", field: "starts_at", op: "after", value: "2026-07-15" }).outcome,
      "not_matched",
    );
  });

  it("handles an inclusive between range", () => {
    assert.equal(
      ev({
        type: "date",
        field: "starts_at",
        op: "between",
        value: "2026-07-01",
        valueTo: "2026-07-31",
      }).outcome,
      "matched",
    );
    assert.equal(
      ev({
        type: "date",
        field: "starts_at",
        op: "between",
        value: "2026-08-01",
        valueTo: "2026-08-31",
      }).outcome,
      "not_matched",
    );
  });

  it("reports unavailable when the date is missing", () => {
    const c = ctx({ row: row({ starts_at: null }) });
    const res = ev({ type: "date", field: "starts_at", op: "after", value: "2026-07-01" }, c);
    assert.equal(res.outcome, "unavailable");
    assert.match(res.reason ?? "", /not populated/);
  });

  it("resolves relative scopes against the fixed now", () => {
    // NOW is 2026-07-14 → next_7_days is 14th..21st inclusive.
    assert.equal(
      ev({ type: "date", field: "starts_at", op: "in_scope", scope: "next_7_days" }).outcome,
      "matched",
    );
    assert.equal(
      ev({ type: "date", field: "starts_at", op: "in_scope", scope: "today" }).outcome,
      "not_matched",
    );
  });

  it("evaluates a scheduler stage date column", () => {
    const c = ctx({ row: row({ show_starts_at: "2026-07-16T10:00:00.000Z" }) });
    assert.equal(
      ev({ type: "date", field: "show_starts_at", op: "on_or_after", value: "2026-07-16" }, c)
        .outcome,
      "matched",
    );
  });
});

describe("duration conditions", () => {
  it("measures the total span", () => {
    // 2026-07-15T09:00Z → 2026-07-17T17:00Z = 56 hours.
    assert.equal(
      ev({ type: "duration", scope: "total", quantifier: "any", op: "lt", value: 3, unit: "days" })
        .outcome,
      "matched",
    );
    assert.equal(
      ev({ type: "duration", scope: "total", quantifier: "any", op: "lt", value: 2, unit: "days" })
        .outcome,
      "not_matched",
    );
  });

  it("reports unavailable when the opportunity has no dates", () => {
    const c = ctx({ row: row({ starts_at: null, ends_at: null }) });
    const res = ev(
      { type: "duration", scope: "total", quantifier: "any", op: "lt", value: 3, unit: "days" },
      c,
    );
    assert.equal(res.outcome, "unavailable");
  });

  it("measures ANY of the populated stages", () => {
    const c = ctx({
      row: row({
        starts_at: null,
        ends_at: null,
        show_starts_at: "2026-07-15T09:00:00.000Z",
        show_ends_at: "2026-07-15T13:00:00.000Z", // 4h
        load_starts_at: "2026-07-15T07:00:00.000Z",
        load_ends_at: "2026-07-15T09:00:00.000Z", // 2h
      }),
    });
    assert.equal(
      ev({ type: "duration", scope: "stages", quantifier: "any", op: "gt", value: 3, unit: "hours" }, c)
        .outcome,
      "matched",
    );
    assert.equal(
      ev({ type: "duration", scope: "stages", quantifier: "all", op: "gt", value: 3, unit: "hours" }, c)
        .outcome,
      "not_matched",
    );
  });

  it("reports unavailable when no stage dates exist", () => {
    const c = ctx({ row: row({ starts_at: null, ends_at: null }) });
    const res = ev(
      { type: "duration", scope: "stages", quantifier: "any", op: "gt", value: 1, unit: "hours" },
      c,
    );
    assert.equal(res.outcome, "unavailable");
    assert.match(res.reason ?? "", /stage dates/);
  });

  it("stage scope ignores the opportunity's own dates", () => {
    const c = ctx({ row: row({ starts_at: "2026-07-15T09:00:00Z", ends_at: "2026-07-15T10:00:00Z" }) });
    const res = ev(
      { type: "duration", scope: "stages", quantifier: "any", op: "gt", value: 1, unit: "hours" },
      c,
    );
    assert.equal(res.outcome, "unavailable");
  });
});

describe("product conditions", () => {
  it("is unavailable when line items were never fetched", () => {
    const c = ctx({ items: null });
    const res = ev({ type: "product", op: "has", productId: 5 }, c);
    assert.equal(res.outcome, "unavailable");
    assert.match(res.reason ?? "", /have not been fetched/);
  });

  it("answers definitively for a fetched-but-empty item list", () => {
    const c = ctx({ items: [] });
    assert.equal(ev({ type: "product", op: "has", productId: 5 }, c).outcome, "not_matched");
    assert.equal(ev({ type: "product", op: "has_not", productId: 5 }, c).outcome, "matched");
  });

  it("matches on product id", () => {
    const c = ctx({ items: [item()] });
    assert.equal(ev({ type: "product", op: "has", productId: 5 }, c).outcome, "matched");
    assert.equal(ev({ type: "product", op: "has", productId: 6 }, c).outcome, "not_matched");
    assert.equal(ev({ type: "product", op: "has_not", productId: 6 }, c).outcome, "matched");
    assert.equal(ev({ type: "product", op: "has_not", productId: 5 }, c).outcome, "not_matched");
  });

  it("matches on product name across items and the product catalogue", () => {
    const products = new Map<number, ProductInfo>([
      [5, { name: "LED Panel 1m", product_group_id: 2, product_group_name: "Lighting" }],
    ]);
    const c = ctx({ items: [item()], products });
    assert.equal(
      ev({ type: "product", op: "name_contains", value: "led" }, c).outcome,
      "matched",
    );
    assert.equal(
      ev({ type: "product", op: "name_contains", value: "truss" }, c).outcome,
      "not_matched",
    );
  });

  it("cannot answer when a product line never resolved", () => {
    const c = ctx({ items: [item({ product_id: null })] });
    const res = ev({ type: "product", op: "has", productId: 6 }, c);
    assert.equal(res.outcome, "unavailable");
    assert.match(res.reason ?? "", /not resolved to a Product/);
  });

  it("does not treat group headers / subtotals as unresolved products", () => {
    const c = ctx({ items: [item({ product_id: null, item_type: "Product", is_group: 1 })] });
    assert.equal(ev({ type: "product", op: "has", productId: 6 }, c).outcome, "not_matched");
  });
});

describe("product group conditions", () => {
  const products = new Map<number, ProductInfo>([
    [5, { name: "LED Panel 1m", product_group_id: 2, product_group_name: "Lighting" }],
    [9, { name: "Truss 3m", product_group_id: null, product_group_name: null }],
  ]);

  it("is unavailable when line items were never fetched", () => {
    assert.equal(
      ev({ type: "product_group", op: "has", productGroupId: 2 }, ctx({ items: null })).outcome,
      "unavailable",
    );
  });

  it("derives the group through the product", () => {
    const c = ctx({ items: [item()], products });
    assert.equal(
      ev({ type: "product_group", op: "has", productGroupId: 2 }, c).outcome,
      "matched",
    );
    assert.equal(
      ev({ type: "product_group", op: "has", productGroupId: 3 }, c).outcome,
      "not_matched",
    );
    assert.equal(
      ev({ type: "product_group", op: "has_not", productGroupId: 3 }, c).outcome,
      "matched",
    );
  });

  it("treats a product with no group as a definite non-member", () => {
    const c = ctx({ items: [item({ product_id: 9, product_group_id: null })], products });
    assert.equal(
      ev({ type: "product_group", op: "has", productGroupId: 2 }, c).outcome,
      "not_matched",
    );
  });

  it("cannot answer while a product line's product is unsynced", () => {
    const c = ctx({ items: [item({ product_id: 999 })], products });
    const res = ev({ type: "product_group", op: "has", productGroupId: 2 }, c);
    assert.equal(res.outcome, "unavailable");
    assert.match(res.reason ?? "", /not resolved to a product group/);
  });

  it("matches on product group name", () => {
    const c = ctx({ items: [item()], products });
    assert.equal(
      ev({ type: "product_group", op: "name_contains", value: "light" }, c).outcome,
      "matched",
    );
    assert.equal(
      ev({ type: "product_group", op: "name_contains", value: "audio" }, c).outcome,
      "not_matched",
    );
  });
});

describe("group combination (three-valued logic)", () => {
  const MATCH: Condition = normaliseConditions({
    type: "field",
    field: "subject",
    op: "contains",
    value: "wedding",
  });
  const NO_MATCH: Condition = normaliseConditions({
    type: "field",
    field: "subject",
    op: "contains",
    value: "product-launch",
  });
  const UNKNOWN: Condition = normaliseConditions({
    type: "field",
    field: "charge_total",
    op: "gt",
    value: 1000,
  });

  const unknownCtx = ctx({ row: row({ charge_total: null }) });

  function group(logic: "AND" | "OR", children: Condition[]) {
    return evaluateCondition({ type: "group", logic, children }, unknownCtx);
  }

  it("AND short-circuits on a definite non-match", () => {
    assert.equal(group("AND", [MATCH, NO_MATCH]).outcome, "not_matched");
  });

  it("AND is unavailable when nothing is definitely false", () => {
    const res = group("AND", [MATCH, UNKNOWN]);
    assert.equal(res.outcome, "unavailable");
    assert.match(res.reason ?? "", /not populated/);
  });

  it("AND is matched when every child matches", () => {
    assert.equal(group("AND", [MATCH, MATCH]).outcome, "matched");
  });

  it("OR short-circuits on a definite match", () => {
    assert.equal(group("OR", [NO_MATCH, MATCH]).outcome, "matched");
  });

  it("OR is unavailable when nothing is definitely true", () => {
    assert.equal(group("OR", [NO_MATCH, UNKNOWN]).outcome, "unavailable");
  });

  it("OR is not_matched when every child is definitely false", () => {
    assert.equal(group("OR", [NO_MATCH, NO_MATCH]).outcome, "not_matched");
  });

  it("an unavailable child survives only while it could change the answer", () => {
    // AND: a false sibling already settles it, so unavailable is discarded.
    assert.equal(group("AND", [NO_MATCH, UNKNOWN]).outcome, "not_matched");
    // OR: a true sibling already settles it, so unavailable is discarded.
    assert.equal(group("OR", [MATCH, UNKNOWN]).outcome, "matched");
  });
});

describe("summarise", () => {
  it("tallies all three outcomes", () => {
    const s = summarise([
      { outcome: "matched" },
      { outcome: "matched" },
      { outcome: "not_matched" },
      { outcome: "unavailable", reason: "x" },
    ]);
    assert.deepEqual(s, { matched: 2, notMatched: 1, unavailable: 1 });
  });
});

describe("contextFor", () => {
  it("reports items as null when they were never fetched", () => {
    const dataset = {
      rows: [row({ id: 42, items_fetched: 0 })],
      itemsById: new Map<number, ItemRow[]>(),
      products: new Map<number, ProductInfo>(),
      timeZone: TZ,
      now: NOW,
    };
    assert.equal(contextFor(dataset, dataset.rows[0]).items, null);
  });

  it("reports an empty array when they were fetched and there were none", () => {
    const dataset = {
      rows: [row({ id: 42, items_fetched: 1 })],
      itemsById: new Map<number, ItemRow[]>(),
      products: new Map<number, ProductInfo>(),
      timeZone: TZ,
      now: NOW,
    };
    assert.deepEqual(contextFor(dataset, dataset.rows[0]).items, []);
  });
});
