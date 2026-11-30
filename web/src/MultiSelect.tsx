import { useState } from "react";

/**
 * Dropdown multi-select with removable chips. Replaces the raw <select multiple>
 * so selected values stay visible and clearing one value doesn't clear others.
 */
export default function MultiSelect({
  options, selected, onChange, label = "Filter", emptyLabel = "All",
}: {
  options: string[];
  selected: string[];
  onChange: (next: string[]) => void;
  label?: string;
  emptyLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  function toggle(option: string) {
    onChange(selected.includes(option)
      ? selected.filter((s) => s !== option)
      : [...selected, option]);
  }
  return (
    <div className="multi-select">
      <span className="multi-label">{label}</span>
      <button type="button" className="multi-trigger" aria-expanded={open}
        onClick={() => setOpen((v) => !v)}>
        <span>{selected.length ? `${selected.length} selected` : emptyLabel}</span>
        <span className="chev">{open ? "▴" : "▾"}</span>
      </button>
      {open && (
        <div className="multi-menu">
          {options.length === 0 && <p className="muted">No options available.</p>}
          {options.map((o) => (
            <label key={o}>
              <input type="checkbox" checked={selected.includes(o)}
                onChange={() => toggle(o)} />
              <span>{o}</span>
            </label>
          ))}
          {selected.length > 0 && (
            <button type="button" className="btn small" onClick={() => onChange([])}>Clear selection</button>
          )}
        </div>
      )}
      {selected.length > 0 && (
        <div className="multi-chips">
          {selected.map((s) => (
            <button key={s} type="button" className="chip removable"
              aria-label={`Remove ${s} filter`} onClick={() => toggle(s)}>
              {s} <span aria-hidden="true">✕</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
