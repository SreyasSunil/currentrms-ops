import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { dayKey, inDayRange, displayDateTime } from "./display.js";

describe("raw date helpers (no timezone conversion)", () => {
  it("uses the raw date part, not a shifted local day", () => {
    assert.equal(dayKey("2026-07-15T21:00:00.000Z"), "2026-07-15");
    assert.equal(dayKey("2026-07-15 21:00:00 +00:00"), "2026-07-15");
  });

  it("formats DD/MM/YYYY HH:MM from the raw value", () => {
    assert.equal(displayDateTime("2026-07-15T21:00:00.000Z"), "15/07/2026 21:00");
    assert.equal(displayDateTime("2026-01-10T09:05:00.000Z"), "10/01/2026 09:05");
  });

  it("filters by the raw day", () => {
    const value = "2026-07-15T21:00:00.000Z";
    assert.equal(inDayRange(value, "2026-07-15", "2026-07-15"), true);
    assert.equal(inDayRange(value, "2026-07-16", "2026-07-16"), false);
    assert.equal(inDayRange(value, null, null), true);
  });

  it("returns unavailable for missing or broken values", () => {
    assert.equal(dayKey(null), null);
    assert.equal(displayDateTime("not-a-date"), "not-a-date");
    assert.equal(inDayRange(null, "2026-01-01", null), false);
  });
});
