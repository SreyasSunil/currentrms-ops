import { useCallback, useState } from "react";

/**
 * Floating tooltip for sidebar items. The sidebar's menu scrolls, and a
 * scroll container clips CSS ::after tooltips, so this one is fixed-positioned
 * next to the hovered (or keyboard-focused) item instead.
 */
export function useNavTooltip() {
  const [tip, setTip] = useState<{ title: string; text: string; top: number; left: number } | null>(null);
  const bind = useCallback((title: string, text: string | undefined) => {
    if (!text) return {};
    const show = (el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      setTip({ title, text, top: r.top + r.height / 2, left: r.right + 12 });
    };
    return {
      onMouseEnter: (e: React.MouseEvent<HTMLElement>) => show(e.currentTarget),
      onFocus: (e: React.FocusEvent<HTMLElement>) => { if (e.currentTarget.matches(":focus-visible")) show(e.currentTarget); },
      onMouseLeave: () => setTip(null),
      onBlur: () => setTip(null),
      onClick: () => setTip(null),
    };
  }, []);
  const node = tip && (
    <div className="nav-tooltip" role="tooltip" style={{ top: tip.top, left: tip.left }}>
      <strong>{tip.title}</strong><span>{tip.text}</span>
    </div>
  );
  return { bind, node };
}
