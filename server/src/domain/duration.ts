/**
 * Date / duration maths.
 *
 * Two distinct concerns are handled here and they must not be confused:
 *
 *  1. **Duration** — elapsed time between two instants. This is absolute and
 *     timezone-independent: a 2-hour work order is 2 hours regardless of where
 *     you sit. We compute it from the raw UTC instants.
 *
 *  2. **Date bucketing** — "happening today", "in the next 7 days". These ARE
 *     timezone-dependent, because "today" means different calendar days in
 *     different zones. We resolve them against a configured IANA timezone
 *     (falling back to the system zone) using `Intl`, so the dashboard agrees
 *     with what the team sees in Current RMS.
 *
 * Current RMS returns date-times as UTC, ISO 8601 with milliseconds
 * (e.g. `2015-06-28T23:00:00.000Z`). It also returns space-separated values
 * with offsets in Liquid output (`2021-04-12 16:00:00 +0000`), so the parser
 * accepts both.
 */

export type DurationUnit = "minutes" | "hours" | "days";

export const MS_PER_MINUTE = 60_000;
export const MS_PER_HOUR = 3_600_000;
/** A "day" for duration purposes is 24h of elapsed time, not a calendar day. */
export const MS_PER_DAY = 86_400_000;

/** Parse a Current RMS datetime. Returns null for blank/unparseable input. */
export function parseInstant(value: unknown): Date | null {
  if (value == null) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== "string") return null;
  const s = value.trim();
  if (!s) return null;
  // Normalise "2021-04-12 16:00:00 +0000" -> ISO-ish so Date can parse it.
  const normalised = s.includes(" ")
    ? s.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})$/, "$1T$2$3:$4")
    : s;
  const t = Date.parse(normalised);
  return Number.isNaN(t) ? null : new Date(t);
}

/** Elapsed milliseconds between two instants, or null if either is missing. */
export function durationMs(start: unknown, end: unknown): number | null {
  const a = parseInstant(start);
  const b = parseInstant(end);
  if (!a || !b) return null;
  const diff = b.getTime() - a.getTime();
  // Negative durations mean the data is inconsistent; surface as unavailable
  // rather than showing a nonsense negative number.
  return diff >= 0 ? diff : null;
}

/** Convert a millisecond duration into the requested unit. */
export function toUnit(ms: number, unit: DurationUnit): number {
  const divisor =
    unit === "minutes" ? MS_PER_MINUTE : unit === "hours" ? MS_PER_HOUR : MS_PER_DAY;
  return ms / divisor;
}

/**
 * Evaluate a duration against a bound.
 * `op` is the comparison to apply between the actual duration and `bound`.
 */
export function meetsDurationBound(
  ms: number,
  op: "lt" | "lteq" | "gt" | "gteq" | "eq",
  bound: number,
  unit: DurationUnit,
): boolean {
  const actual = toUnit(ms, unit);
  const epsilon = 1e-9; // guards float drift on exact equality
  switch (op) {
    case "lt":
      return actual < bound - epsilon;
    case "lteq":
      return actual <= bound + epsilon;
    case "gt":
      return actual > bound + epsilon;
    case "gteq":
      return actual >= bound - epsilon;
    case "eq":
      return Math.abs(actual - bound) <= epsilon;
  }
}

/** Human-friendly duration, e.g. `1h 30m`, `2d 3h`, `45m`. */
export function formatDuration(ms: number | null): string {
  if (ms == null) return "—";
  if (ms < 0) return "—";
  const totalMinutes = Math.round(ms / MS_PER_MINUTE);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const days = Math.floor(ms / MS_PER_DAY);
  const hours = Math.floor((ms % MS_PER_DAY) / MS_PER_HOUR);
  const minutes = Math.floor((ms % MS_PER_HOUR) / MS_PER_MINUTE);
  if (days > 0) {
    return minutes > 0 ? `${days}d ${hours}h ${minutes}m` : `${days}d ${hours}h`;
  }
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
}

/** Decimal hours, rounded to 2dp — used by charts and CSV export. */
export function durationHours(ms: number | null): number | null {
  if (ms == null) return null;
  return Math.round((ms / MS_PER_HOUR) * 100) / 100;
}

// ---------------------------------------------------------------------------
// Timezone-aware calendar helpers
// ---------------------------------------------------------------------------

/** Resolve the operating timezone: explicit config, else system zone. */
// Routes call this per row; validating a zone builds an Intl formatter, so
// remember the zones already known to be valid.
const validZones = new Set<string>();
export function resolveTimeZone(configured?: string | null): string {
  if (configured) {
    if (validZones.has(configured)) return configured;
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone: configured });
      validZones.add(configured);
      return configured;
    } catch {
      /* fall through to system zone */
    }
  }
  // The system zone can't change while the process runs; looking it up costs
  // ~75µs, which adds seconds when called once per row.
  if (systemZone === null) {
    try {
      systemZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      systemZone = "UTC";
    }
  }
  return systemZone;
}
let systemZone: string | null = null;

interface DateParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
}

function partsInZone(date: Date, timeZone: string): DateParts {
  const p = partsInZoneDetailed(date, timeZone);
  return { year: p.year, month: p.month, day: p.day };
}

interface DetailedParts extends DateParts {
  hour: number;
  minute: number;
  second: number;
}

// Building an Intl.DateTimeFormat is expensive (~80µs); list endpoints call this
// once per row, so one formatter per timezone is cached and reused.
const zoneFormatters = new Map<string, Intl.DateTimeFormat>();
function zoneFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = zoneFormatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
    zoneFormatters.set(timeZone, fmt);
  }
  return fmt;
}

function partsInZoneDetailed(date: Date, timeZone: string): DetailedParts {
  const fmt = zoneFormatter(timeZone);
  // en-CA yields `YYYY-MM-DD, HH:MM:SS` (or with a T, depending on ICU).
  const parts = fmt.formatToParts(date);
  const pick = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? "0");
  return {
    year: pick("year"),
    month: pick("month"),
    day: pick("day"),
    hour: pick("hour") % 24, // some ICU builds render midnight as 24
    minute: pick("minute"),
    second: pick("second"),
  };
}

/** `YYYY-MM-DD` for an instant in the operating timezone. */
// Every real UTC offset (and DST switch) is a whole multiple of 15 minutes, so
// all instants inside the same UTC 15-minute slot share one local calendar day.
// Caching by slot makes per-row day checks on 30k+ jobs cheap (Intl is ~10µs/call).
const DAY_SLOT_MS = 15 * 60_000;
const dayCache = new Map<string, string>();
export function calendarDay(date: Date, timeZone: string): string {
  const slot = Math.floor(date.getTime() / DAY_SLOT_MS);
  const key = `${timeZone}|${slot}`;
  const hit = dayCache.get(key);
  if (hit !== undefined) return hit;
  const p = partsInZone(date, timeZone);
  const day = `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
  if (dayCache.size > 200_000) dayCache.clear(); // bounded; refills on demand
  dayCache.set(key, day);
  return day;
}

/** Midnight (00:00) of a `YYYY-MM-DD` day, as an instant. */
export function startOfDay(day: string, timeZone: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  // Start at the UTC midnight of the target date, then correct for the zone
  // offset. Comparing *wall-clock* values (rather than calendar days) also
  // fixes the time-of-day, which is what makes DST boundaries work: without
  // it, local midnight in a UTC+1 zone would resolve to 01:00 local.
  let guess = new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
  const targetWall = Date.UTC(y, m - 1, d, 0, 0, 0);
  for (let i = 0; i < 5; i++) {
    const p = partsInZoneDetailed(guess, timeZone);
    const localWall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const diff = localWall - targetWall;
    if (diff === 0) break;
    guess = new Date(guess.getTime() - diff);
  }
  return guess;
}

/** Shift a `YYYY-MM-DD` string by whole days. */
export function addDays(day: string, days: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(
    dt.getUTCDate(),
  ).padStart(2, "0")}`;
}

/** Today's calendar day in the operating timezone. */
export function todayInZone(timeZone: string, now = new Date()): string {
  return calendarDay(now, timeZone);
}

/**
 * Resolve a relative date scope into an inclusive `[from, to]` day range.
 * Used by monitoring rules' "date scope" setting.
 */
export type DateScope = "all" | "today" | "tomorrow" | "next_7_days" | "next_30_days" | "this_month" | "this_week" | "next_week";

export function resolveDateScope(
  scope: DateScope,
  timeZone: string,
  now = new Date(),
): { from: string | null; to: string | null } {
  const today = todayInZone(timeZone, now);
  switch (scope) {
    case "today":
      return { from: today, to: today };
    case "tomorrow": {
      const t = addDays(today, 1);
      return { from: t, to: t };
    }
    case "next_7_days":
      return { from: today, to: addDays(today, 7) };
    case "next_30_days":
      return { from: today, to: addDays(today, 30) };
    case "this_month": {
      const [y, m] = today.split("-").map(Number);
      const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return { from: `${y}-${String(m).padStart(2, "0")}-01`, to: `${y}-${String(m).padStart(2, "0")}-${String(last).padStart(2, "0")}` };
    }
    case "this_week": {
      const dow = new Date(`${today}T00:00:00Z`).getUTCDay(); // 0=Sun
      const offsetToMonday = (dow + 6) % 7;
      const monday = addDays(today, -offsetToMonday);
      return { from: monday, to: addDays(monday, 6) };
    }
    case "next_week": {
      const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
      const offsetToMonday = (dow + 6) % 7;
      const nextMonday = addDays(today, -offsetToMonday + 7);
      return { from: nextMonday, to: addDays(nextMonday, 6) };
    }
    case "all":
    default:
      return { from: null, to: null };
  }
}

/** Bucket a date by granularity, for charting. Returns e.g. `2026-11-26`. */
export function bucketKey(date: Date, granularity: "day" | "week" | "month", timeZone: string): string {
  const day = calendarDay(date, timeZone);
  if (granularity === "day") return day;
  if (granularity === "month") return day.slice(0, 7);
  // week: Monday-based ISO-ish week start
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  const offsetToMonday = (dow + 6) % 7;
  return addDays(day, -offsetToMonday);
}
