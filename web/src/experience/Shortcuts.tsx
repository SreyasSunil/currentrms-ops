import { useEffect, useRef } from "react";
import CloseButton from "../CloseButton";

/**
 * Global keyboard shortcuts. "g" then a letter jumps to a page (like Gmail /
 * GitHub). Ignored while typing in a field, and when a modifier is held so
 * browser shortcuts keep working.
 */
export const GO_KEYS: Array<{ key: string; page: string }> = [
  { key: "d", page: "Dashboard" }, { key: "c", page: "Sales" }, { key: "o", page: "Opportunities" }, { key: "w", page: "Work Orders" },
  { key: "u", page: "Upcoming Jobs" }, { key: "p", page: "Product Monitoring" }, { key: "g", page: "Product Groups" },
  { key: "r", page: "Monitoring Rules" }, { key: "n", page: "Notifications" }, { key: "l", page: "Synchronization Logs" },
  { key: "s", page: "Settings" }, { key: "a", page: "Admin" },
];

export const OTHER_KEYS: Array<{ keys: string[]; label: string }> = [
  { keys: ["/"], label: "Focus the search box on this page" },
  { keys: ["["], label: "Collapse or expand the sidebar" },
  { keys: ["t"], label: "Switch light / dark theme" },
  { keys: ["v"], label: "Show or hide values (when allowed)" },
  { keys: ["?"], label: "Show this list" },
  { keys: ["Esc"], label: "Close a panel or dialog" },
];

const typing = (el: EventTarget | null) => {
  const t = el as HTMLElement | null;
  return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
};

export function useShortcuts(actions: {
  go: (page: string) => void; toggleSidebar: () => void; toggleTheme: () => void;
  toggleValues?: () => void; openHelp: () => void; pages: readonly string[];
}) {
  const ref = useRef(actions);
  ref.current = actions;
  useEffect(() => {
    let pendingG = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
      const a = ref.current;
      if (pendingG && Date.now() - pendingG < 1200) {
        pendingG = 0;
        const target = GO_KEYS.find((g) => g.key === e.key.toLowerCase());
        if (target && a.pages.includes(target.page)) { e.preventDefault(); a.go(target.page); }
        return;
      }
      switch (e.key) {
        case "g": pendingG = Date.now(); return;
        case "/": {
          const box = document.querySelector<HTMLInputElement>(
            "#main-content input[type='search'], #main-content .card-head input:not([type]), #main-content .card-head input[type='text']");
          if (box) { e.preventDefault(); box.focus(); box.select(); }
          return;
        }
        case "[": e.preventDefault(); a.toggleSidebar(); return;
        case "t": a.toggleTheme(); return;
        case "v": a.toggleValues?.(); return;
        case "?": e.preventDefault(); a.openHelp(); return;
        default:
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

export function ShortcutsHelp({ open, onClose, pages }: { open: boolean; onClose: () => void; pages: readonly string[] }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="kbd-backdrop" onClick={onClose}>
      <div className="kbd-dialog" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" onClick={(e) => e.stopPropagation()}>
        <div className="kbd-head"><h2>Keyboard shortcuts</h2><CloseButton onClick={onClose} label="Close shortcuts" /></div>
        <div className="kbd-grid">
          <section>
            <h3>Go to a page</h3>
            {GO_KEYS.filter((g) => pages.includes(g.page)).map((g) => (
              <div className="kbd-row" key={g.key}><span><kbd>g</kbd> then <kbd>{g.key}</kbd></span><span>{g.page}</span></div>
            ))}
          </section>
          <section>
            <h3>Anywhere</h3>
            {OTHER_KEYS.map((o) => (
              <div className="kbd-row" key={o.label}><span>{o.keys.map((k) => <kbd key={k}>{k}</kbd>)}</span><span>{o.label}</span></div>
            ))}
          </section>
        </div>
      </div>
    </div>
  );
}
