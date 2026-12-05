/** The one close control used by every drawer, dialog and popover (top right). */
export default function CloseButton({ onClick, label = "Close", className = "" }: {
  onClick: () => void; label?: string; className?: string;
}) {
  return (
    <button type="button" className={`close-x ${className}`} onClick={onClick} aria-label={label} title={`${label}  (Esc)`}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4"
        strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
    </button>
  );
}
