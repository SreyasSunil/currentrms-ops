import { useCallback, useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import CloseButton from "./CloseButton";

// Open drawers, newest last: Escape closes only the top one (a job opened
// from a product list sits on top of that list).
const openStack: symbol[] = [];

/**
 * Right-hand slide-over, fixed to the viewport with its own scroll container.
 * Uses a ref-based close callback so keyboard listeners never re-register
 * during data loads (a common source of "stuck" panels).
 *
 * Rendered into document.body: cards use transforms / backdrop-filter, which
 * would otherwise trap a position:fixed panel inside the card and clip it.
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
  const idRef = useRef(Symbol("drawer"));

  useEffect(() => {
    if (!open) return;
    const id = idRef.current;
    openStack.push(id);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && openStack[openStack.length - 1] === id) { e.stopPropagation(); stableClose(); }
    };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // Move focus into the panel for keyboard/screen-reader users.
    panelRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      const at = openStack.indexOf(id);
      if (at >= 0) openStack.splice(at, 1);
      document.body.style.overflow = previous;
    };
  }, [open, stableClose]);

  if (!open) return null;

  return createPortal(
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
          <CloseButton onClick={stableClose} label="Close panel" />
        </header>
        <div className="drawer-body">{children}</div>
      </aside>
    </div>,
    // In browser full screen only the full-screen element is drawn, so open
    // inside it (e.g. a job clicked in the full-screen schedule).
    document.fullscreenElement ?? document.body,
  );
}
