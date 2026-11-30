/** Accessible on/off switch for boolean settings. */
export default function Toggle({
  checked, onChange, label, description, disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
}) {
  return (
    <label className={`toggle-control ${disabled ? "disabled" : ""}`}>
      <button type="button" role="switch" aria-checked={checked}
        aria-label={label} disabled={disabled}
        className={`switch ${checked ? "on" : ""}`}
        onClick={() => onChange(!checked)}>
        <span className="switch-knob" />
      </button>
      <span className="toggle-copy">
        <span className="toggle-label">{label}</span>
        {description && <span className="toggle-desc">{description}</span>}
      </span>
    </label>
  );
}
