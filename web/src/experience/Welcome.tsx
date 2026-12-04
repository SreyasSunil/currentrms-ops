import { useEffect, useState } from "react";
import type { AuthUser } from "../api";

/**
 * Dashboard welcome: personalised greeting, a one-line picture of the day,
 * quick-start actions and onboarding tips (full list on a first visit,
 * afterwards a single tip of the day that can be hidden).
 */
const TIPS = [
  { title: "Click any job", text: "Rows in every table — and bars in the schedule — open the full job with its equipment." },
  { title: "Press ? for shortcuts", text: "g then d, o, w, u… jumps between pages; / focuses search; [ collapses the sidebar." },
  { title: "Export what you see", text: "Every table has Export CSV: it exports all rows matching your current filters." },
  { title: "Schedule views", text: "The work order schedule has Week, Month, Quarter and Year views; hover a bar for its phases." },
  { title: "Sales reports", text: "If your role includes Sales, the Sales page breaks values down by month, salesperson, customer, product group and country." },
  { title: "Rules watch for you", text: "Monitoring rules re-check after every sync and post to Notifications when new jobs match." },
];
const ONBOARDED_KEY = "currentrms.onboarded";
const TIP_HIDDEN_KEY = "currentrms.tipHiddenOn";

function zone() { return localStorage.getItem("currentrms.timeZone") || Intl.DateTimeFormat().resolvedOptions().timeZone; }
function hourNow() { return Number(new Intl.DateTimeFormat("en-GB", { timeZone: zone(), hour: "numeric", hour12: false }).format(new Date())) % 24; }
function today() { return new Intl.DateTimeFormat("en-CA", { timeZone: zone() }).format(new Date()); }
const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

export interface QuickAction { label: string; hint: string; onClick: () => void; icon: string }

export default function Welcome({ user, summary, actions }: {
  user: AuthUser; summary: string; actions: QuickAction[];
}) {
  const [onboarded, setOnboarded] = useState(() => read(ONBOARDED_KEY) === "1");
  const [tipHidden, setTipHidden] = useState(() => read(TIP_HIDDEN_KEY) === today());
  const [hour, setHour] = useState(hourNow);
  useEffect(() => { const t = window.setInterval(() => setHour(hourNow()), 60_000); return () => window.clearInterval(t); }, []);

  const greeting = hour < 5 ? "Working late" : hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const full = (user.name || user.email.split("@")[0]).trim();
  // First name for people ("Sreyas"); a role-style account name stays whole
  // ("Super Admin", not "Super").
  const first = /^(super\s+)?admin(istrator)?$/i.test(full) ? full : full.split(/\s+/)[0];
  const name = first.charAt(0).toUpperCase() + first.slice(1);
  const tip = TIPS[Math.floor(Date.parse(today()) / 86_400_000) % TIPS.length];
  const dateLine = new Intl.DateTimeFormat("en-GB", { timeZone: zone(), weekday: "long", day: "numeric", month: "long" }).format(new Date());

  return (
    <section className="welcome card" aria-label="Welcome">
      <div className="welcome-main">
        <div className="welcome-copy">
          <span className="welcome-date">{dateLine}</span>
          <h2>{greeting}, {name} <span className="wave" aria-hidden="true">👋</span></h2>
          <p>{summary}</p>
        </div>
        <div className="quick-actions">
          {actions.map((a) => (
            <button key={a.label} className="quick-action" onClick={a.onClick} title={a.hint}>
              <span className="qa-icon" aria-hidden="true">{a.icon}</span>
              <span><strong>{a.label}</strong><small>{a.hint}</small></span>
            </button>
          ))}
        </div>
      </div>

      {!onboarded ? (
        <div className="onboarding">
          <div className="onboarding-head">
            <strong>New here? A few things worth knowing</strong>
            <button className="btn small" onClick={() => { write(ONBOARDED_KEY, "1"); setOnboarded(true); }}>Got it</button>
          </div>
          <ol>{TIPS.slice(0, 4).map((t) => <li key={t.title}><strong>{t.title}.</strong> {t.text}</li>)}</ol>
        </div>
      ) : !tipHidden && (
        <div className="tip-of-day">
          <span className="tip-badge">Tip</span>
          <span><strong>{tip.title}.</strong> {tip.text}</span>
          <button className="toast-close" aria-label="Hide today's tip" onClick={() => { write(TIP_HIDDEN_KEY, today()); setTipHidden(true); }}>×</button>
        </div>
      )}
    </section>
  );
}

/** Animate a number from 0 to its value (respects reduced motion). */
export function useCountUp(value: number, ms = 900): number {
  const [shown, setShown] = useState(value);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || !Number.isFinite(value)) { setShown(value); return; }
    let raf = 0;
    const start = performance.now();
    const step = (t: number) => {
      const p = Math.min(1, (t - start) / ms);
      setShown(Math.round(value * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return shown;
}
