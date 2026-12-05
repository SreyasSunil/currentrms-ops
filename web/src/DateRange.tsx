import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import CloseButton from "./CloseButton";

export interface Range { from: string; to: string }

// Ranges are offsets in days from today: [start, end]. Planning looks ahead,
// so the forward windows come first after "Last 7 days".
type Preset = { key: string; label: string; span: [number, number] | "all" | "custom" };
const PRESETS: Preset[] = [
  { key: "all", label: "All time", span: "all" },
  { key: "last7", label: "Last 7 days", span: [-7, 0] },
  { key: "next7", label: "Next 7 days", span: [0, 7] },
  { key: "next30", label: "Next 30 days", span: [0, 30] },
  { key: "next90", label: "Next 90 days", span: [0, 90] },
  { key: "custom", label: "Custom", span: "custom" },
];

const key = (d: Date) => d.toISOString().slice(0, 10);
const parseKey = (s: string): Date | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
};
const dayOffset = (n: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + n);
  return key(d);
};
const format = (s: string) => {
  const d = parseKey(s);
  if (!d) return "—";
  return `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`;
};
const presetFor = (from: string, to: string): string => {
  if (!from && !to) return "all";
  for (const p of PRESETS) {
    if (Array.isArray(p.span) && from === dayOffset(p.span[0]) && to === dayOffset(p.span[1])) return p.key;
  }
  return "custom";
};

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
              aria-label={format(day)} aria-pressed={isEdge}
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
 * Date range control used everywhere.
 *
 * All edits are staged locally: clicking presets or calendar days never
 * triggers a data load. The user presses **Apply** to commit the range.
 * The calendar is portalled to <body> so it is never clipped by a drawer or
 * covered by table headers, and it flips above the trigger near the viewport
 * bottom.
 */
export default function DateRange({
  value, onChange, fromLabel = "From", toLabel = "To", compact = false,
}: {
  value: Range;
  onChange: (range: Range) => void;
  fromLabel?: string;
  toLabel?: string;
  compact?: boolean;
}) {
  const [draft, setDraft] = useState<Range>(value);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const [anchor, setAnchor] = useState<Date>(() => {
    const base = parseKey(value.from) ?? new Date();
    return new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), 1));
  });
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => { setDraft(value); }, [value.from, value.to]);

  const dirty = draft.from !== value.from || draft.to !== value.to;
  const selectedPreset = presetFor(draft.from, draft.to);

  const months = useMemo(() => [
    anchor,
    new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + 1, 1)),
  ], [anchor]);

  function place() {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(520, window.innerWidth - 24);
    const height = popoverRef.current?.offsetHeight ?? 360;
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
    const below = rect.bottom + 6;
    const top = below + height > window.innerHeight - 12
      ? Math.max(12, rect.top - height - 6)
      : below;
    setPosition({ left, top });
  }

  useEffect(() => {
    if (!open) return;
    place();
    const onOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      // discard staged changes when dismissed without Apply
      setDraft(value); setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setDraft(value); setOpen(false); }
    };
    const onScroll = () => setOpen(false);
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onScroll);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onScroll);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, value.from, value.to]);

  function pick(day: string) {
    if (!draft.from || (draft.from && draft.to)) {
      setDraft({ from: day, to: "" });
      return;
    }
    const from = draft.from <= day ? draft.from : day;
    const to = draft.from <= day ? day : draft.from;
    setDraft({ from, to });
  }
  function choosePreset(presetKey: string) {
    const span = PRESETS.find((p) => p.key === presetKey)?.span;
    if (span === "all") { setDraft({ from: "", to: "" }); return; }
    if (Array.isArray(span)) { setDraft({ from: dayOffset(span[0]), to: dayOffset(span[1]) }); return; }
  }
  function apply() {
    onChange(draft);
    setOpen(false);
  }
  function clear() {
    setDraft({ from: "", to: "" });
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
            className={`preset ${selectedPreset === p.key ? "active" : ""}`}
            aria-pressed={selectedPreset === p.key}
            onClick={() => choosePreset(p.key)}>
            {p.label}
          </button>
        ))}
      </div>
      <div className="range-picker">
        <span className="range-label">{fromLabel === "From" ? "Date range" : fromLabel}</span>
        <div className="range-controls">
          <button type="button" className="range-trigger" ref={triggerRef}
            aria-expanded={open} aria-label={`${fromLabel} / ${toLabel}: ${label}`}
            onClick={() => setOpen((v) => !v)}>
            <span aria-hidden="true">▦</span>
            <span className="range-value">{label}</span>
            <span className="chev">{open ? "▴" : "▾"}</span>
          </button>
          <button type="button" className="btn small apply-range" disabled={!dirty}
            onClick={apply}>Apply</button>
        </div>
      </div>
      {open && createPortal(
        <div className="range-popover" role="dialog" aria-label="Choose date range"
          ref={popoverRef} style={{ left: position.left, top: position.top }}>
          <div className="cal-nav">
            <button type="button" className="btn tiny" aria-label="Previous month"
              onClick={() => setAnchor(new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() - 1, 1)))}>‹</button>
            <span className="cal-hint">
              {draft.from && !draft.to ? `End after ${format(draft.from)}` : "Click a start date"}
            </span>
            <button type="button" className="btn tiny" aria-label="Next month"
              onClick={() => setAnchor(new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + 1, 1)))}>›</button>
            <CloseButton onClick={() => setOpen(false)} label="Close calendar" className="small" />
          </div>
          <div className="cal-months">
            {months.map((m, i) => <MonthGrid key={i} month={m} from={draft.from} to={draft.to} onPick={pick} />)}
          </div>
          <div className="cal-footer">
            <span className="muted">{format(draft.from)} → {format(draft.to)}</span>
            <span className="cal-footer-actions">
              <button type="button" className="btn small" onClick={clear}>Clear</button>
              <button type="button" className="btn primary small" onClick={apply}>Apply range</button>
            </span>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
