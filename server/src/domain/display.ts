/**
 * Display-timezone helpers.
 *
 * Current RMS stores instants as UTC ISO strings but users read dates in
 * their document timezone (DD/MM/YYYY HH:MM). Every day/night boundary and
 * every label must be computed in that same zone, never from the UTC string.
 */
import { calendarDay, parseInstant } from "./duration.js";

/** Calendar day key (YYYY-MM-DD) for an instant in the operating timezone. */
export function dayKey(value: unknown, timeZone: string): string | null {
  const date = parseInstant(value);
  return date ? calendarDay(date, timeZone) : null;
}

/** True when an instant's local calendar day is inside [from, to]. */
export function inDayRange(value: unknown, from: string | null, to: string | null, timeZone: string): boolean {
  if (!from && !to) return true;
  const day = dayKey(value, timeZone);
  if (!day) return false;
  if (from && day < from) return false;
  if (to && day > to) return false;
  return true;
}

/** Local "today" as YYYY-MM-DD in the operating timezone. */
export function todayKey(timeZone: string, now = new Date()): string {
  return calendarDay(now, timeZone);
}

/** Local day N days back from today. */
export function daysBackKey(days: number, timeZone: string, now = new Date()): string {
  const d = new Date(now.getTime());
  d.setUTCDate(d.getUTCDate() - days);
  return calendarDay(d, timeZone);
}

/** DD/MM/YYYY HH:MM in the operating timezone, matching Current RMS display. */
export function displayDateTime(value: unknown, timeZone: string): string {
  const date = parseInstant(value);
  if (!date) return "—";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${get("day")}/${get("month")}/${get("year")} ${hour}:${get("minute")}`;
}
