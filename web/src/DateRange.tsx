import { useEffect, useMemo, useRef, useState } from "react";

export interface Range { from: string; to: string }

const PRESETS: Array<{ key: string; label: string; days: number | null }> = [
  { key: "all", label: "All time", days: null },
  { key: "7", label: "Last 7 days", days: 7 },
  { key: "30", label: "Last 30 days", days: 30 },
  { key: "90", label: "Last 90 days", days: 90 },
  { key: "custom", label: "Custom", days: -1 },
];

const key = (d: Date) => d.toISOString().slice(0, 10);
const parseKey = (s: string): Date | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
};
const daysAgo = (n: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return key(d);
};
const format = (s: string) => {
  const d = parseKey(s);
  if (!d) return "—";
  return `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`;
};

function matchPreset(from: string, to: string): string {
  if (!from && !to) return "all";
  for (const p of PRESETS) {
    if (p.days && p.days > 0 && from === daysAgo(p.days) && to === key(new Date())) return p.key;
  }
  return "custom";
}

/** One month grid for the range calendar. */
function MonthGrid({
  month, from, to, onPick,
}: {
  month: Date;
  from: string;
  to: string;
  onPick: (day: string) => void;
}) {
  const year = month.getUTCFullYear();
  const monthIndex = month.getUTCMonth();
  const first = new Date(Date.UTC(year, monthIndex, 1));
  const leading = first.getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const cells: Array<string | null> = [
    ...Array.from({ length: leading }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => key(new Date(Date.UTC(year, monthIndex, i + 1)))),
  ];
  const label = new Intl.DateTimeFormat("en-GB", {
    month: "long", year: "numeric", timeZone: "UTC",
  }).format(month);

  return (
    <div className="cal-month">
      <div className="cal-month-label">{label}</div>
      <div className="cal-weekdays" aria-hidden="true">
        {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => <span key={i}>{d}</span>)}
      </div>
      <div className="cal-days">
        {cells.map((day, i) => {
          if (!day) return <span className="cal-empty" key={`e${i}`} />;
          const inRange = Boolean(from && to && day >= from && day <= to);
          const isEdge = day === from || day === to;
          const today = day === key(new Date());
          return (
            <button key={day} type="button"
              className={`cal-day ${inRange ? "in-range" : ""} ${isEdge ? "edge" : ""} ${today ? "today" : ""}`}
              aria-label={format(day)}
              aria-pressed={isEdge}
              onClick={() => onPick(day)}>
              {Number(day.slice(8))}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * One date-range control used across the app: preset pills + a dual-month
 * calendar picker. Click a start day, then an end day. Presets still work for
 * quick common ranges. Values remain YYYY-MM-DD calendar days.
 */
export default function DateRange({
  value, onChange, fromLabel = "From", toLabel = "To", compact = false,
}: {
  value: Range;
  onChange: (range: Range) => void;
  fromLabel?: string;
  /** Kept for API compatibility; the picker labels both ends together. */
  toLabel?: string;
  compact?: boolean;
}) {
  const [preset, setPreset] = useState(() => matchPreset(value.from, value.to));
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<Date>(() => {
    const base = parseKey(value.from) ?? new Date();
    return new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), 1));
  });
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => { setPreset(matchPreset(value.from, value.to)); }, [value.from, value.to]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  const months = useMemo(() => [
    anchor,
    new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + 1, 1)),
  ], [anchor]);

  function pick(keyValue: string) {
    setPreset("custom");
    if (!value.from || (value.from && value.to)) {
      onChange({ from: keyValue, to: "" });
      return;
    }
    const from = value.from <= keyValue ? value.from : keyValue;
    const to = value.from <= keyValue ? keyValue : value.from;
    onChange({ from, to });
    setOpen(false);
  }
  function choosePreset(presetKey: string) {
    setPreset(presetKey);
    const days = PRESETS.find((p) => p.key === presetKey)?.days;
    if (days === null) onChange({ from: "", to: "" });
    else if (days && days > 0) onChange({ from: daysAgo(days), to: key(new Date()) });
    setOpen(false);
  }
  function clear() {
    setPreset("all");
    onChange({ from: "", to: "" });
    setOpen(false);
  }

  const label = value.from && value.to
    ? `${format(value.from)} → ${format(value.to)}`
    : value.from ? `${format(value.from)} → …` : "Any date";

  return (
    <div className={`date-range ${compact ? "compact" : ""}`} ref={rootRef}>
      <div className="date-presets" role="group" aria-label="Date range presets">
        {PRESETS.map((p) => (
          <button key={p.key} type="button"
            className={`preset ${preset === p.key ? "active" : ""}`}
            aria-pressed={preset === p.key}
            onClick={() => choosePreset(p.key)}>
            {p.label}
          </button>
        ))}
      </div>
      <div className="range-picker">
        <span className="range-label">{fromLabel === "From" ? "Date range" : fromLabel}</span>
        <button type="button" className="range-trigger" aria-expanded={open}
          aria-label={`${fromLabel} / ${toLabel}: ${label}`} onClick={() => setOpen((v) => !v)}>
          <span aria-hidden="true">▦</span>
          <span className="range-value">{label}</span>
          <span className="chev">{open ? "▴" : "▾"}</span>
        </button>
        {open && (
          <div className="range-popover" role="dialog" aria-label="Choose date range">
            <div className="cal-nav">
              <button type="button" className="btn tiny" aria-label="Previous month"
                onClick={() => setAnchor(new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() - 1, 1)))}>‹</button>
              <span className="cal-hint">
                {value.from && !value.to ? "Choose an end date" : "Choose a start date"}
              </span>
              <button type="button" className="btn tiny" aria-label="Next month"
                onClick={() => setAnchor(new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + 1, 1)))}>›</button>
            </div>
            <div className="cal-months">
              {months.map((m, i) => <MonthGrid key={i} month={m} from={value.from} to={value.to} onPick={pick} />)}
            </div>
            <div className="cal-footer">
              <span className="muted">{format(value.from)} → {format(value.to)}</span>
              <button type="button" className="btn small" onClick={clear}>Clear</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
