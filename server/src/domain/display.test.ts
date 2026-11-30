import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { dayKey, inDayRange, displayDateTime } from "./display.js";

const ZONE = "Asia/Dubai";

describe("display helpers (document timezone)", () => {
  it("uses the local calendar day, not the UTC day", () => {
    // 21:00 UTC is 01:00 the next day in Dubai.
    assert.equal(dayKey("2026-07-15T21:00:00.000Z", ZONE), "2026-07-16");
    assert.equal(dayKey("2026-07-15T09:00:00.000Z", ZONE), "2026-07-15");
  });

  it("formats DD/MM/YYYY HH:MM in the document timezone", () => {
    assert.equal(displayDateTime("2026-07-15T21:00:00.000Z", ZONE), "16/07/2026 01:00");
    assert.equal(displayDateTime("2026-07-15T09:00:00.000Z", ZONE), "15/07/2026 13:00");
  });

  it("filters by local day boundaries", () => {
    const value = "2026-07-15T21:00:00.000Z"; // 16 July local
    assert.equal(inDayRange(value, "2026-07-16", "2026-07-16", ZONE), true);
    assert.equal(inDayRange(value, "2026-07-15", "2026-07-15", ZONE), false);
    assert.equal(inDayRange(value, null, null, ZONE), true);
  });

  it("returns unavailable for missing or broken dates", () => {
    assert.equal(dayKey(null, ZONE), null);
    assert.equal(displayDateTime("not-a-date", ZONE), "—");
    assert.equal(inDayRange(null, "2026-01-01", null, ZONE), false);
  });
});
