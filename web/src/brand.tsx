import { useEffect } from "react";
import { createPortal } from "react-dom";
import CloseButton from "./CloseButton";

// Filled in by Vite at build time (vite.config.ts → define).
declare const __APP_VERSION__: string;
declare const __BUILD_DATE__: string;

export const APP_VERSION = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";
export const BUILD_DATE = typeof __BUILD_DATE__ === "string" ? __BUILD_DATE__ : "";

/**
 * The SR_ mark. The underscore is drawn as a bar sitting on the text baseline,
 * so it stays in line with "SR" instead of dropping below like a typed "_".
 */
export function SrMark({ blink = true, className = "" }: { blink?: boolean; className?: string }) {
  return (
    <span className={`sr-mark ${className}`} aria-label="SR_" role="img">
      <span aria-hidden="true">SR</span><span className={`sr-bar ${blink ? "blink" : ""}`} aria-hidden="true" />
    </span>
  );
}

function buildLabel(): string {
  if (!BUILD_DATE) return `v${APP_VERSION}`;
  const d = new Date(BUILD_DATE);
  return `v${APP_VERSION} · built ${d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`;
}

/** Small "crafted by SR_" credit; clicking it opens the About dialog. */
export function SrCredit({ onClick, prefix = "crafted by" }: { onClick?: () => void; prefix?: string }) {
  const body = <>{prefix} <SrMark /></>;
  return onClick
    ? <button type="button" className="sr-credit" onClick={onClick} title="About Current RMS Ops">{body}</button>
    : <span className="sr-credit">{body}</span>;
}

export function AboutDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="kbd-backdrop about-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="kbd-dialog about-dialog" role="dialog" aria-modal="true" aria-label="About Current RMS Ops">
        <div className="about-head">
          <div className="about-logo"><SrMark blink={false} /></div>
          <div className="about-title">
            <strong>Current RMS Ops</strong>
            <span className="muted">{buildLabel()}</span>
          </div>
          <CloseButton onClick={onClose} label="Close" className="small" />
        </div>
        <p className="about-credit">Designed and developed by Sreyas (<SrMark blink={false} />)</p>
        <p className="muted about-small">
          A read-only monitoring and operations dashboard for Current RMS. Built with React, Express,
          Recharts and SQLite — open-source libraries used under their own licences.
        </p>
      </div>
    </div>,
    document.fullscreenElement ?? document.body,
  );
}

/** Signature in the browser console (F12). */
export function logSignature() {
  try {
    console.log(
      "%cSR%c▁%c\nCurrent RMS Ops — crafted by Sreyas\n%c" + buildLabel() + " · read-only",
      "font: 600 28px ui-monospace, Consolas, monospace; color: #a5b4fc; letter-spacing: 1px",
      "font: 600 28px ui-monospace, Consolas, monospace; color: #818cf8",
      "font: 13px system-ui; color: inherit",
      "font: 11px system-ui; color: #94a3b8",
    );
  } catch { /* console unavailable */ }
}
