import { useEffect, useRef, useState } from "react";
import { SrMark } from "../brand";

/**
 * Boot screen: a radar sweeping over "jobs" with a live pulse trace — the app
 * watches Current RMS. Shown once per browser session while the session is
 * checked, at least MIN_MS so it never flashes, then fades out.
 */
const MIN_MS = 1700;
const LINES = ["Connecting to Current RMS…", "Reading work orders…", "Checking monitoring rules…", "Preparing your dashboard…"];
const BLIPS = [[62, 30], [28, 58], [70, 66], [44, 22], [80, 46], [36, 76]];

export function shouldShowSplash(): boolean {
  try {
    if (sessionStorage.getItem("currentrms.splashShown") === "1") return false;
  } catch { /* storage blocked: still fine to show */ }
  return true;
}

export default function Splash({ ready, onDone }: { ready: boolean; onDone: () => void }) {
  const [line, setLine] = useState(0);
  const [minElapsed, setMinElapsed] = useState(false);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(() => setMinElapsed(true), MIN_MS);
    const l = window.setInterval(() => setLine((n) => (n + 1) % LINES.length), 650);
    return () => { window.clearTimeout(t); window.clearInterval(l); };
  }, []);

  // The removal timer must outlive re-renders: when it was cleared by the
  // effect's own cleanup (re-run once `leaving` flipped), onDone never ran and
  // the splash stayed in the page — visible wherever its fade-out animation
  // didn't run to the end, covering the sign-in screen on other devices.
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  const started = useRef(false);
  useEffect(() => {
    if (!ready || !minElapsed || started.current) return;
    started.current = true;
    setLeaving(true);
    try { sessionStorage.setItem("currentrms.splashShown", "1"); } catch { /* ignore */ }
    window.setTimeout(() => onDoneRef.current(), 520);
  }, [ready, minElapsed]);

  return (
    <div className={`splash ${leaving ? "leaving" : ""}`} role="status" aria-label="Loading Current RMS Monitoring">
      <div className="splash-glow" />
      <div className="splash-radar" aria-hidden="true">
        <div className="radar-ring r1" /><div className="radar-ring r2" /><div className="radar-ring r3" />
        <div className="radar-cross" />
        <div className="radar-sweep" />
        {BLIPS.map(([x, y], i) => (
          <span key={i} className="radar-blip" style={{ left: `${x}%`, top: `${y}%`, animationDelay: `${i * 0.33}s` }} />
        ))}
        <div className="splash-mark">CR</div>
      </div>
      <svg className="splash-pulse" viewBox="0 0 300 40" aria-hidden="true">
        <path d="M0 20 H70 L82 20 L90 6 L100 34 L110 12 L118 20 H180 L190 20 L198 9 L207 31 L215 20 H300" />
      </svg>
      <div className="splash-title">
        <strong>Current RMS</strong>
        <span>Monitoring &amp; Operations</span>
        <small className="splash-by">by <SrMark /></small>
      </div>
      <p className="splash-line" key={line}>{LINES[line]}</p>
      <div className="splash-bar"><span /></div>
    </div>
  );
}
