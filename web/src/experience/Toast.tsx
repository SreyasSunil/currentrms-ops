import { useEffect, useState } from "react";

/**
 * Lightweight toast notifications. Call `toast("Saved")` from anywhere; the
 * single <Toaster/> mounted in the app shell renders them. Toasts are also
 * announced to screen readers (role="status").
 */
export type ToastTone = "success" | "info" | "warning" | "error";
interface ToastItem { id: number; message: string; tone: ToastTone; detail?: string; leaving?: boolean }

let nextId = 1;
let items: ToastItem[] = [];
const listeners = new Set<(list: ToastItem[]) => void>();
const emit = () => listeners.forEach((l) => l([...items]));

function dismiss(id: number) {
  items = items.map((t) => (t.id === id ? { ...t, leaving: true } : t));
  emit();
  window.setTimeout(() => { items = items.filter((t) => t.id !== id); emit(); }, 220);
}

export function toast(message: string, options: { tone?: ToastTone; detail?: string; durationMs?: number } = {}): void {
  const id = nextId++;
  items = [...items.slice(-3), { id, message, tone: options.tone ?? "success", detail: options.detail }];
  emit();
  window.setTimeout(() => dismiss(id), options.durationMs ?? (options.tone === "error" ? 6000 : 3500));
}

const ICON: Record<ToastTone, string> = { success: "✓", info: "i", warning: "!", error: "×" };

export function Toaster() {
  const [list, setList] = useState<ToastItem[]>(items);
  useEffect(() => { listeners.add(setList); return () => { listeners.delete(setList); }; }, []);
  return (
    <div className="toaster" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={`toast ${t.tone} ${t.leaving ? "leaving" : ""}`}>
          <span className="toast-icon" aria-hidden="true">{ICON[t.tone]}</span>
          <div className="toast-text"><strong>{t.message}</strong>{t.detail && <small>{t.detail}</small>}</div>
          <button className="toast-close" aria-label="Dismiss" onClick={() => dismiss(t.id)}>×</button>
          <span className="toast-timer" />
        </div>
      ))}
    </div>
  );
}
