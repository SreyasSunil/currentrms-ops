/**
 * Raw date helpers — NO timezone conversion.
 *
 * Current RMS timestamps are kept exactly as received (UTC ISO strings).
 * Calendar-day keys use the date part of that raw string, and display uses
 * the same raw values formatted DD/MM/YYYY HH:MM. Nothing is shifted to a
 * local timezone; calculations stay faithful to the source data.
 */
/** Calendar day key (YYYY-MM-DD) taken directly from the raw instant. */
export function dayKey(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  const match = value.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

/** True when a raw instant's own calendar day is inside [from, to]. */
export function inDayRange(value: unknown, from: string | null, to: string | null): boolean {
  if (!from && !to) return true;
  const day = dayKey(value);
  if (!day) return false;
  if (from && day < from) return false;
  if (to && day > to) return false;
  return true;
}

/** DD/MM/YYYY HH:MM from the raw instant, with no timezone shift. */
export function displayDateTime(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (!match) return value;
  const [, y, m, d, hh, mm] = match;
  return `${d}/${m}/${y} ${hh}:${mm}`;
}
