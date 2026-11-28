import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ConditionError,
  describeCondition,
  normaliseConditions,
} from "./conditions.js";

describe("normaliseConditions — structure", () => {
  it("accepts a nested AND/OR tree", () => {
    const tree = normaliseConditions({
      type: "group",
      logic: "AND",
      children: [
        { type: "field", field: "state", op: "eq", value: 3 },
        {
          type: "group",
          logic: "OR",
          children: [
            { type: "field", field: "subject", op: "contains", value: "wedding" },
            { type: "field", field: "tag_list", op: "contains", value: "urgent" },
          ],
        },
      ],
    });
    assert.equal(tree.type, "group");
    if (tree.type !== "group") return;
    assert.equal(tree.logic, "AND");
    assert.equal(tree.children.length, 2);
    assert.equal(tree.children[1].type, "group");
  });

  it("rejects a non-object", () => {
    assert.throws(() => normaliseConditions("nope"), ConditionError);
    assert.throws(() => normaliseConditions(null), ConditionError);
  });

  it("rejects an unknown condition type and names the allowed ones", () => {
    assert.throws(
      () => normaliseConditions({ type: "magic" }, "conditions"),
      (err: unknown) =>
        err instanceof ConditionError &&
        err.path === "conditions.type" &&
        /group, field, date, duration/.test(err.message),
    );
  });

  it("rejects an empty group", () => {
    assert.throws(
      () => normaliseConditions({ type: "group", logic: "AND", children: [] }),
      (err: unknown) => err instanceof ConditionError && /at least one/.test(err.message),
    );
  });

  it("rejects deeply nested groups (max depth 8)", () => {
    let tree: unknown = { type: "field", field: "subject", op: "eq", value: "x" };
    for (let i = 0; i < 9; i++) {
      tree = { type: "group", logic: "AND", children: [tree] };
    }
    assert.throws(() => normaliseConditions(tree), ConditionError);
  });

  it("reports the JSON path of the offending node", () => {
    assert.throws(
      () =>
        normaliseConditions({
          type: "group",
          logic: "AND",
          children: [
            { type: "field", field: "state", op: "eq", value: 1 },
            { type: "field", field: "not_a_column", op: "eq", value: 1 },
          ],
        }),
      (err: unknown) =>
        err instanceof ConditionError && err.path === "conditions.children[1].field",
    );
  });
});

describe("normaliseConditions — field nodes", () => {
  it("rejects a field that is not in the allow-list", () => {
    assert.throws(
      () => normaliseConditions({ type: "field", field: "raw", op: "eq", value: "x" }),
      (err: unknown) => err instanceof ConditionError && /Unknown field/.test(err.message),
    );
  });

  it("rejects an operator that the field kind does not support", () => {
    // `subject` is text — `gt` is meaningless for it.
    assert.throws(
      () => normaliseConditions({ type: "field", field: "subject", op: "gt", value: "x" }),
      (err: unknown) => err instanceof ConditionError && /not valid for a text field/.test(err.message),
    );
    // `is_work_order` is boolean — only eq/neq.
    assert.throws(
      () => normaliseConditions({ type: "field", field: "is_work_order", op: "contains", value: "true" }),
      ConditionError,
    );
  });

  it("requires a value except for is_empty / is_not_empty", () => {
    assert.throws(
      () => normaliseConditions({ type: "field", field: "subject", op: "eq" }),
      (err: unknown) => err instanceof ConditionError && /Expected a non-empty string/.test(err.message),
    );
    const ok = normaliseConditions({ type: "field", field: "subject", op: "is_empty" });
    assert.equal(ok.type, "field");
    if (ok.type === "field") assert.equal(ok.value, undefined);
  });

  it("requires a non-empty array for in / not_in", () => {
    assert.throws(
      () => normaliseConditions({ type: "field", field: "state", op: "in", value: [] }),
      ConditionError,
    );
    const ok = normaliseConditions({ type: "field", field: "state", op: "in", value: [1, 3] });
    assert.deepEqual(ok.type === "field" ? ok.value : null, [1, 3]);
  });

  it("normalises boolean values for bool fields", () => {
    const ok = normaliseConditions({ type: "field", field: "is_work_order", op: "eq", value: 1 });
    assert.equal(ok.type === "field" ? ok.value : null, true);
  });

  it("rejects a non-numeric value on a numeric field", () => {
    assert.throws(
      () => normaliseConditions({ type: "field", field: "charge_total", op: "gt", value: "lots" }),
      (err: unknown) => err instanceof ConditionError && /finite number/.test(err.message),
    );
  });
});

describe("normaliseConditions — date nodes", () => {
  it("accepts a between range", () => {
    const ok = normaliseConditions({
      type: "date",
      field: "starts_at",
      op: "between",
      value: "2026-07-01",
      valueTo: "2026-07-31",
    });
    assert.equal(ok.type, "date");
  });

  it("rejects a malformed day", () => {
    assert.throws(
      () => normaliseConditions({ type: "date", field: "starts_at", op: "before", value: "July" }),
      (err: unknown) => err instanceof ConditionError && /YYYY-MM-DD/.test(err.message),
    );
  });

  it("rejects an impossible calendar day", () => {
    assert.throws(
      () => normaliseConditions({ type: "date", field: "starts_at", op: "before", value: "2026-02-31" }),
      (err: unknown) => err instanceof ConditionError && /Not a real calendar day/.test(err.message),
    );
  });

  it("rejects a reversed between range", () => {
    assert.throws(
      () =>
        normaliseConditions({
          type: "date",
          field: "starts_at",
          op: "between",
          value: "2026-07-31",
          valueTo: "2026-07-01",
        }),
      (err: unknown) => err instanceof ConditionError && /before its lower bound/.test(err.message),
    );
  });

  it("rejects the meaningless 'all' scope", () => {
    assert.throws(
      () => normaliseConditions({ type: "date", field: "starts_at", op: "in_scope", scope: "all" }),
      (err: unknown) => err instanceof ConditionError && /not a filter/.test(err.message),
    );
  });

  it("rejects an unknown date field", () => {
    assert.throws(
      () => normaliseConditions({ type: "date", field: "flys_at", op: "before", value: "2026-01-01" }),
      ConditionError,
    );
  });
});

describe("normaliseConditions — duration nodes", () => {
  it("normalises the quantifier away for the total scope", () => {
    const ok = normaliseConditions({
      type: "duration",
      scope: "total",
      quantifier: "all",
      op: "lt",
      value: 2,
      unit: "days",
    });
    assert.equal(ok.type, "duration");
    if (ok.type === "duration") {
      assert.equal(ok.scope, "total");
      // `all` over a single span is meaningless — normalised to `any`.
      assert.equal(ok.quantifier, "any");
    }
  });

  it("keeps the quantifier for the stages scope", () => {
    const ok = normaliseConditions({
      type: "duration",
      scope: "stages",
      quantifier: "all",
      op: "gt",
      value: 4,
      unit: "hours",
    });
    if (ok.type === "duration") assert.equal(ok.quantifier, "all");
  });

  it("rejects a bad unit / scope / quantifier", () => {
    const base = { type: "duration", scope: "total", quantifier: "any", op: "lt", value: 1 };
    assert.throws(() => normaliseConditions({ ...base, unit: "fortnights" }), ConditionError);
    assert.throws(() => normaliseConditions({ ...base, scope: "everything", unit: "days" }), ConditionError);
    assert.throws(
      () => normaliseConditions({ ...base, scope: "stages", unit: "days", quantifier: "some" }),
      ConditionError,
    );
  });
});

describe("normaliseConditions — product nodes", () => {
  it("accepts has / has_not with an id", () => {
    const ok = normaliseConditions({ type: "product", op: "has", productId: 42 });
    assert.equal(ok.type, "product");
    if (ok.type === "product") assert.equal(ok.productId, 42);
  });

  it("rejects has without an id", () => {
    assert.throws(
      () => normaliseConditions({ type: "product", op: "has" }),
      (err: unknown) => err instanceof ConditionError && /positive productId/.test(err.message),
    );
  });

  it("rejects name_contains with an id", () => {
    assert.throws(
      () => normaliseConditions({ type: "product", op: "name_contains", value: "LED", productId: 3 }),
      (err: unknown) => err instanceof ConditionError && /takes a name, not an id/.test(err.message),
    );
  });

  it("requires productGroupId (not productId) on group conditions", () => {
    assert.throws(
      () => normaliseConditions({ type: "product_group", op: "has", productId: 3 }),
      (err: unknown) => err instanceof ConditionError && /positive productGroupId/.test(err.message),
    );
    const ok = normaliseConditions({ type: "product_group", op: "has", productGroupId: 7 });
    assert.equal(ok.type, "product_group");
  });

  it("rejects an unknown product operator", () => {
    assert.throws(
      () => normaliseConditions({ type: "product", op: "owns", productId: 1 }),
      ConditionError,
    );
  });
});

describe("describeCondition", () => {
  it("renders a readable summary of a nested tree", () => {
    const tree = normaliseConditions({
      type: "group",
      logic: "AND",
      children: [
        { type: "field", field: "state", op: "eq", value: 3 },
        { type: "field", field: "charge_total", op: "gt", value: 1000 },
      ],
    });
    const text = describeCondition(tree);
    assert.match(text, /Lifecycle state is 3/);
    assert.match(text, /Charge total is greater than 1000/);
    assert.match(text, / AND /);
  });

  it("renders a duration condition with its scope", () => {
    const tree = normaliseConditions({
      type: "duration",
      scope: "stages",
      quantifier: "any",
      op: "lt",
      value: 2,
      unit: "days",
    });
    assert.match(describeCondition(tree), /extended-scheduler stage \(any\) is under 2 days/);
  });

  it("renders a date scope in words", () => {
    const tree = normaliseConditions({
      type: "date",
      field: "starts_at",
      op: "in_scope",
      scope: "next_7_days",
    });
    assert.match(describeCondition(tree), /falls within next 7 days/);
  });
});
