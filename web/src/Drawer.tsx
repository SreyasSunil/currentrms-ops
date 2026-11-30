import { useCallback, useEffect, useRef, type ReactNode } from "react";

/**
 * Right-hand slide-over, fixed to the viewport with its own scroll container.
 * Uses a ref-based close callback so keyboard listeners never re-register
 * during data loads (a common source of "stuck" panels).
 */
export default function Drawer({
  open, onClose, title, subtitle, children, wide = false,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: ReactNode;
  wide?: boolean;
}) {
  const panelRef = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const stableClose = useCallback(() => closeRef.current(), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") stableClose(); };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // Move focus into the panel for keyboard/screen-reader users.
    panelRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [open, stableClose]);

  if (!open) return null;

  return (
    <div className="drawer-backdrop" onMouseDown={(e) => {
      if (e.target === e.currentTarget) stableClose();
    }}>
      <aside ref={panelRef} tabIndex={-1} className={`drawer ${wide ? "wide" : ""}`}
        role="dialog" aria-modal="true" aria-label={title}>
        <header className="drawer-head">
          <div className="drawer-heading">
            <h2>{title}</h2>
            {subtitle && <p className="muted">{subtitle}</p>}
          </div>
          <button type="button" className="btn icon-btn" onClick={stableClose}
            aria-label="Close panel">✕</button>
        </header>
        <div className="drawer-body">{children}</div>
      </aside>
    </div>
  );
}
