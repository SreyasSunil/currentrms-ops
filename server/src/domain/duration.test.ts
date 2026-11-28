import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  parseInstant,
  durationMs,
  meetsDurationBound,
  formatDuration,
  toUnit,
  addDays,
  calendarDay,
  startOfDay,
  resolveDateScope,
  bucketKey,
  MS_PER_HOUR,
  MS_PER_DAY,
} from "./duration.js";

describe("parseInstant", () => {
  it("parses UTC ISO with milliseconds (the format Current RMS returns)", () => {
    const d = parseInstant("2015-06-28T23:00:00.000Z");
    assert.ok(d);
    assert.equal(d.toISOString(), "2015-06-28T23:00:00.000Z");
  });

  it("parses the space-separated form with offset (Liquid output)", () => {
    const d = parseInstant("2021-04-12 16:00:00 +0000");
    assert.ok(d);
    assert.equal(d.toISOString(), "2021-04-12T16:00:00.000Z");
  });

  it("returns null for blank or unparseable input", () => {
    assert.equal(parseInstant(null), null);
    assert.equal(parseInstant(undefined), null);
    assert.equal(parseInstant(""), null);
    assert.equal(parseInstant("   "), null);
    assert.equal(parseInstant("not a date"), null);
    assert.equal(parseInstant(42), null);
  });

  it("accepts a Date instance unchanged", () => {
    const now = new Date();
    assert.equal(parseInstant(now), now);
  });
});

describe("durationMs", () => {
  it("computes elapsed time across a date boundary", () => {
    // 22:00 one day -> 02:00 the next = 4 hours, despite the date change.
    const ms = durationMs("2026-03-01T22:00:00.000Z", "2026-03-02T02:00:00.000Z");
    assert.equal(ms, 4 * MS_PER_HOUR);
  });

  it("is timezone-independent (absolute elapsed time)", () => {
    // Same two instants expressed in different offsets.
    const a = durationMs("2026-03-01T22:00:00.000Z", "2026-03-02T02:00:00.000Z");
    const b = durationMs("2026-03-02T01:00:00.000+03:00", "2026-03-02T05:00:00.000+03:00");
    assert.equal(a, b);
  });

  it("returns null when either endpoint is missing", () => {
    assert.equal(durationMs(null, "2026-01-01T00:00:00Z"), null);
    assert.equal(durationMs("2026-01-01T00:00:00Z", null), null);
    assert.equal(durationMs(undefined, undefined), null);
  });

  it("returns null for a negative duration rather than a nonsense value", () => {
    assert.equal(durationMs("2026-01-02T00:00:00Z", "2026-01-01T00:00:00Z"), null);
  });

  it("handles a zero-length span", () => {
    assert.equal(durationMs("2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"), 0);
  });
});

describe("meetsDurationBound", () => {
  const twoHours = 2 * MS_PER_HOUR;

  it("lt excludes an exactly-equal duration", () => {
    assert.equal(meetsDurationBound(twoHours, "lt", 2, "hours"), false);
    assert.equal(meetsDurationBound(twoHours - 1, "lt", 2, "hours"), true);
  });

  it("lteq includes an exactly-equal duration", () => {
    assert.equal(meetsDurationBound(twoHours, "lteq", 2, "hours"), true);
  });

  it("gt excludes an exactly-equal duration", () => {
    assert.equal(meetsDurationBound(twoHours, "gt", 2, "hours"), false);
    assert.equal(meetsDurationBound(twoHours + 1, "gt", 2, "hours"), true);
  });

  it("gteq includes an exactly-equal duration", () => {
    assert.equal(meetsDurationBound(twoHours, "gteq", 2, "hours"), true);
  });

  it("eq matches an exactly-equal duration", () => {
    assert.equal(meetsDurationBound(twoHours, "eq", 2, "hours"), true);
    assert.equal(meetsDurationBound(3 * MS_PER_HOUR, "eq", 2, "hours"), false);
  });

  it("guards float drift on exact equality", () => {
    // 1 day = 24h exactly; comparing in days must still match.
    assert.equal(meetsDurationBound(MS_PER_DAY, "eq", 1, "days"), true);
    assert.equal(meetsDurationBound(MS_PER_DAY, "eq", 24, "hours"), true);
  });

  it("converts units correctly", () => {
    assert.equal(toUnit(90 * 60_000, "hours"), 1.5);
    assert.equal(toUnit(MS_PER_DAY, "hours"), 24);
    assert.equal(toUnit(3 * MS_PER_HOUR, "minutes"), 180);
  });

  it("supports minutes as the unit", () => {
    assert.equal(meetsDurationBound(90 * 60_000, "lt", 120, "minutes"), true);
    assert.equal(meetsDurationBound(150 * 60_000, "lt", 120, "minutes"), false);
  });
});

describe("formatDuration", () => {
  it("formats under an hour in minutes", () => {
    assert.equal(formatDuration(45 * 60_000), "45m");
  });
  it("formats hours and minutes", () => {
    assert.equal(formatDuration(90 * 60_000), "1h 30m");
  });
  it("formats days and hours", () => {
    assert.equal(formatDuration(MS_PER_DAY + 3 * MS_PER_HOUR), "1d 3h");
  });
  it("renders an em dash for missing data", () => {
    assert.equal(formatDuration(null), "—");
    assert.equal(formatDuration(-1), "—");
  });
});

describe("calendar helpers (timezone aware)", () => {
  const tz = "Europe/London";

  it("addDays rolls month and year boundaries", () => {
    assert.equal(addDays("2026-01-31", 1), "2026-02-01");
    assert.equal(addDays("2026-12-31", 1), "2027-01-01");
    assert.equal(addDays("2026-03-01", -1), "2026-02-28");
    assert.equal(addDays("2026-01-01", 7), "2026-01-08");
  });

  it("calendarDay resolves the local day, not the UTC day", () => {
    // 23:30Z on the 26th is still the 26th in London (UTC+0 in November,
    // but the assertion holds for any offset west of +1).
    const d = new Date("2026-11-26T23:30:00.000Z");
    assert.equal(calendarDay(d, tz), "2026-11-26");
    // 23:30Z is already the next day in Tokyo.
    assert.equal(calendarDay(d, "Asia/Tokyo"), "2026-11-27");
  });

  it("startOfDay returns the local midnight instant", () => {
    const midnight = startOfDay("2026-11-26", tz);
    assert.equal(calendarDay(midnight, tz), "2026-11-26");
    // Local midnight in London (GMT in November) is 00:00Z.
    assert.equal(midnight.toISOString(), "2026-11-26T00:00:00.000Z");
  });

  it("startOfDay round-trips across a DST boundary", () => {
    // British Summer Time: local midnight is 23:00Z the previous day.
    const midnight = startOfDay("2026-07-15", "Europe/London");
    assert.equal(calendarDay(midnight, "Europe/London"), "2026-07-15");
    assert.equal(midnight.toISOString(), "2026-07-14T23:00:00.000Z");
  });
});

describe("resolveDateScope", () => {
  const tz = "UTC";
  const now = new Date("2026-11-26T12:00:00.000Z"); // Thursday

  it("today is a single day", () => {
    assert.deepEqual(resolveDateScope("today", tz, now), {
      from: "2026-11-26",
      to: "2026-11-26",
    });
  });

  it("next_7_days spans today through +7", () => {
    assert.deepEqual(resolveDateScope("next_7_days", tz, now), {
      from: "2026-11-26",
      to: "2026-12-03",
    });
  });

  it("next_30_days spans today through +30", () => {
    assert.deepEqual(resolveDateScope("next_30_days", tz, now), {
      from: "2026-11-26",
      to: "2026-12-26",
    });
  });

  it("this_week is Monday-to-Sunday", () => {
    // 2026-11-26 is a Thursday, so the week starts Monday 2026-11-23.
    assert.deepEqual(resolveDateScope("this_week", tz, now), {
      from: "2026-11-23",
      to: "2026-11-29",
    });
  });

  it("next_week is the following Monday-to-Sunday", () => {
    assert.deepEqual(resolveDateScope("next_week", tz, now), {
      from: "2026-11-30",
      to: "2026-12-06",
    });
  });

  it("all leaves both bounds open", () => {
    assert.deepEqual(resolveDateScope("all", tz, now), { from: null, to: null });
  });
});

describe("bucketKey", () => {
  const d = new Date("2026-11-26T15:00:00.000Z");

  it("buckets by day", () => {
    assert.equal(bucketKey(d, "day", "UTC"), "2026-11-26");
  });
  it("buckets by month", () => {
    assert.equal(bucketKey(d, "month", "UTC"), "2026-11");
  });
  it("buckets by week, starting Monday", () => {
    // 2026-11-26 is Thursday -> week starts 2026-11-23.
    assert.equal(bucketKey(d, "week", "UTC"), "2026-11-23");
  });
  it("a Sunday belongs to the week that started the previous Monday", () => {
    const sunday = new Date("2026-11-29T10:00:00.000Z");
    assert.equal(bucketKey(sunday, "week", "UTC"), "2026-11-23");
  });
});
