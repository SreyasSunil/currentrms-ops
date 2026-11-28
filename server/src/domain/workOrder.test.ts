import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isWorkOrder,
  stateLabel,
  schedulerStages,
  evaluateDuration,
  SCHEDULER_STAGES,
} from "./workOrder.js";
import { meetsDurationBound, MS_PER_HOUR } from "./duration.js";
import type { CrmOpportunity } from "../crm/types.js";

const base: CrmOpportunity = {
  id: 1,
  subject: "Test job",
};

describe("isWorkOrder", () => {
  it("is true only for state = Order (3)", () => {
    assert.equal(isWorkOrder({ state: 3 }), true);
    assert.equal(isWorkOrder({ state: 0 }), false); // Inquiry
    assert.equal(isWorkOrder({ state: 1 }), false); // Draft
    assert.equal(isWorkOrder({ state: 2 }), false); // Quotation
  });

  it("is false when state is missing", () => {
    assert.equal(isWorkOrder({}), false);
    assert.equal(isWorkOrder({ state: null }), false);
    assert.equal(isWorkOrder({ state: undefined }), false);
  });

  it("coerces a numeric string state", () => {
    assert.equal(isWorkOrder({ state: "3" as unknown as number }), true);
  });
});

describe("stateLabel", () => {
  it("labels the four lifecycle stages", () => {
    assert.equal(stateLabel(0), "Inquiry");
    assert.equal(stateLabel(1), "Draft");
    assert.equal(stateLabel(2), "Quotation");
    assert.equal(stateLabel(3), "Order");
  });
  it("labels unknown states honestly rather than guessing", () => {
    assert.equal(stateLabel(99), "Unknown");
    assert.equal(stateLabel(null), "Unknown");
    assert.equal(stateLabel(undefined), "Unknown");
  });
});

describe("schedulerStages", () => {
  it("exposes nine stages in operational order", () => {
    assert.equal(SCHEDULER_STAGES.length, 9);
    assert.equal(SCHEDULER_STAGES[0].key, "prep");
    assert.equal(SCHEDULER_STAGES[8].key, "deprep");
  });

  it("omits stages with no dates rather than reporting zero", () => {
    const stages = schedulerStages(base);
    assert.equal(stages.length, 0);
  });

  it("omits a stage whose end is missing (no half-populated stage)", () => {
    const opp: CrmOpportunity = {
      ...base,
      prep_starts_at: "2026-06-01T09:00:00.000Z",
      // prep_ends_at deliberately absent
      load_starts_at: "2026-06-01T10:00:00.000Z",
      load_ends_at: "2026-06-01T11:00:00.000Z",
    };
    const stages = schedulerStages(opp);
    assert.equal(stages.length, 1);
    assert.equal(stages[0].key, "load");
    assert.equal(stages[0].durationMs, MS_PER_HOUR);
  });

  it("returns populated stages with their durations", () => {
    const opp: CrmOpportunity = {
      ...base,
      prep_starts_at: "2026-06-01T09:00:00.000Z",
      prep_ends_at: "2026-06-01T10:30:00.000Z",
      show_starts_at: "2026-06-01T14:00:00.000Z",
      show_ends_at: "2026-06-01T15:00:00.000Z",
    };
    const stages = schedulerStages(opp);
    assert.equal(stages.length, 2);
    assert.equal(stages[0].label, "Prep");
    assert.equal(stages[0].durationMs, 90 * 60_000);
    assert.equal(stages[1].label, "In Use");
    assert.equal(stages[1].durationMs, MS_PER_HOUR);
  });

  it("drops stages with a negative span", () => {
    const opp: CrmOpportunity = {
      ...base,
      prep_starts_at: "2026-06-01T10:00:00.000Z",
      prep_ends_at: "2026-06-01T09:00:00.000Z",
    };
    assert.equal(schedulerStages(opp).length, 0);
  });
});

describe("evaluateDuration — scope 'total'", () => {
  const meets = meetsDurationBound;

  it("matches when the opportunity span is under the bound", () => {
    const opp: CrmOpportunity = {
      ...base,
      starts_at: "2026-06-01T09:00:00.000Z",
      ends_at: "2026-06-01T10:00:00.000Z", // 1 hour
    };
    const res = evaluateDuration(
      opp,
      { scope: "total", quantifier: "any", op: "lt", value: 2, unit: "hours" },
      meets,
    );
    assert.equal(res.outcome, "matched");
  });

  it("does not match when the span meets or exceeds the bound", () => {
    const opp: CrmOpportunity = {
      ...base,
      starts_at: "2026-06-01T09:00:00.000Z",
      ends_at: "2026-06-01T12:00:00.000Z", // 3 hours
    };
    const res = evaluateDuration(
      opp,
      { scope: "total", quantifier: "any", op: "lt", value: 2, unit: "hours" },
      meets,
    );
    assert.equal(res.outcome, "not_matched");
  });

  it("reports 'unavailable' when start or end is missing — never guesses", () => {
    const noEnd: CrmOpportunity = { ...base, starts_at: "2026-06-01T09:00:00.000Z" };
    const res = evaluateDuration(
      noEnd,
      { scope: "total", quantifier: "any", op: "lt", value: 2, unit: "hours" },
      meets,
    );
    assert.equal(res.outcome, "unavailable");
    if (res.outcome === "unavailable") {
      assert.match(res.reason, /start and\/or end/i);
    }
  });

  it("reports 'unavailable' when neither date exists", () => {
    const res = evaluateDuration(
      base,
      { scope: "total", quantifier: "all", op: "gt", value: 8, unit: "hours" },
      meets,
    );
    assert.equal(res.outcome, "unavailable");
  });
});

describe("evaluateDuration — scope 'stages' (ANY vs ALL)", () => {
  const meets = meetsDurationBound;

  // Two stages: Prep = 1h, Load = 3h.
  const opp: CrmOpportunity = {
    ...base,
    prep_starts_at: "2026-06-01T09:00:00.000Z",
    prep_ends_at: "2026-06-01T10:00:00.000Z",
    load_starts_at: "2026-06-01T10:00:00.000Z",
    load_ends_at: "2026-06-01T13:00:00.000Z",
  };

  it("ANY matches when one stage satisfies the condition", () => {
    const res = evaluateDuration(
      opp,
      { scope: "stages", quantifier: "any", op: "lt", value: 2, unit: "hours" },
      meets,
    );
    assert.equal(res.outcome, "matched"); // Prep is 1h
  });

  it("ALL does not match when only one stage satisfies it", () => {
    const res = evaluateDuration(
      opp,
      { scope: "stages", quantifier: "all", op: "lt", value: 2, unit: "hours" },
      meets,
    );
    assert.equal(res.outcome, "not_matched"); // Load is 3h
  });

  it("ALL matches when every stage satisfies the condition", () => {
    const res = evaluateDuration(
      opp,
      { scope: "stages", quantifier: "all", op: "lt", value: 4, unit: "hours" },
      meets,
    );
    assert.equal(res.outcome, "matched");
  });

  it("ANY does not match when no stage satisfies the condition", () => {
    const res = evaluateDuration(
      opp,
      { scope: "stages", quantifier: "any", op: "gt", value: 8, unit: "hours" },
      meets,
    );
    assert.equal(res.outcome, "not_matched");
  });

  it("reports 'unavailable' when no stage dates are populated", () => {
    const res = evaluateDuration(
      base,
      { scope: "stages", quantifier: "any", op: "lt", value: 2, unit: "hours" },
      meets,
    );
    assert.equal(res.outcome, "unavailable");
    if (res.outcome === "unavailable") {
      assert.match(res.reason, /extended-scheduler/i);
    }
  });

  it("stage scope ignores the opportunity's own dates", () => {
    // Opportunity span is 1 hour (would match), but stages say otherwise.
    const mixed: CrmOpportunity = {
      ...base,
      starts_at: "2026-06-01T09:00:00.000Z",
      ends_at: "2026-06-01T10:00:00.000Z",
      prep_starts_at: "2026-06-01T09:00:00.000Z",
      prep_ends_at: "2026-06-01T17:00:00.000Z", // 8 hours
    };
    const res = evaluateDuration(
      mixed,
      { scope: "stages", quantifier: "any", op: "lt", value: 2, unit: "hours" },
      meets,
    );
    assert.equal(res.outcome, "not_matched");
  });
});
