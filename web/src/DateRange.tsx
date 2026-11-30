import { useEffect, useState } from "react";
import { getDisplayTimeZone } from "./types";

export interface Range { from: string; to: string }

const PRESETS: Array<{ key: string; label: string; days: number | null }> = [
  { key: "all", label: "All time", days: null },
  { key: "7", label: "Last 7 days", days: 7 },
  { key: "30", label: "Last 30 days", days: 30 },
  { key: "90", label: "Last 90 days", days: 90 },
  { key: "custom", label: "Custom", days: -1 },
];

function key(d: Date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: getDisplayTimeZone(), year: "numeric", month: "2-digit", day: "2-digit",
  }).format(d);
}
function daysAgo(n: number) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return key(d);
}
function matchPreset(from: string, to: string): string {
  if (!from && !to) return "all";
  for (const p of PRESETS) {
    if (p.days && p.days > 0 && from === daysAgo(p.days) && to === key(new Date())) return p.key;
  }
  return "custom";
}

/**
 * One date-range control used across the app: preset pills + two date boxes.
 * Changing a preset fills both boxes; changing a box switches to Custom.
 * `onChange` fires only when both ends are valid (or both empty for All time).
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
  const [preset, setPreset] = useState(() => matchPreset(value.from, value.to));

  useEffect(() => {
    setPreset(matchPreset(value.from, value.to));
  }, [value.from, value.to]);

  function pick(presetKey: string) {
    setPreset(presetKey);
    const days = PRESETS.find((p) => p.key === presetKey)?.days;
    if (days === null) { onChange({ from: "", to: "" }); return; }
    if (days && days > 0) { onChange({ from: daysAgo(days), to: key(new Date()) }); return; }
  }
  function set(which: keyof Range, v: string) {
    setPreset("custom");
    const next = { ...value, [which]: v };
    if (next.from && next.to && next.from > next.to) return;
    onChange(next);
  }

  return (
    <div className={`date-range ${compact ? "compact" : ""}`}>
      <div className="date-presets" role="group" aria-label="Date range presets">
        {PRESETS.map((p) => (
          <button key={p.key} type="button"
            className={`preset ${preset === p.key ? "active" : ""}`}
            aria-pressed={preset === p.key}
            onClick={() => pick(p.key)}>
            {p.label}
          </button>
        ))}
      </div>
      <div className="date-inputs">
        <label>{fromLabel}<input type="date" value={value.from}
          onChange={(e) => set("from", e.target.value)} /></label>
        <span className="date-arrow" aria-hidden="true">→</span>
        <label>{toLabel}<input type="date" value={value.to}
          onChange={(e) => set("to", e.target.value)} /></label>
        {(value.from || value.to) && (
          <button type="button" className="btn small" onClick={() => {
            setPreset("all"); onChange({ from: "", to: "" });
          }}>Reset</button>
        )}
      </div>
    </div>
  );
}
