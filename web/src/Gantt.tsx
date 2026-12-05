import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { api, type AuthUser } from "./api";
import { usePreference } from "./hooks";
import { dateTime } from "./types";
import OpportunityDrawer from "./OpportunityDetail";
import CloseButton from "./CloseButton";

// Full screen: the browser Fullscreen API where it works (desktop, Android),
// otherwise (iPhone) a fixed overlay; phones held upright get landscape by
// orientation lock, or by turning the chart 90° when the lock isn't allowed.
type FullMode = "off" | "native" | "overlay";
const isPhone = () => window.matchMedia("(pointer: coarse) and (max-width: 900px), (pointer: coarse) and (max-height: 500px)").matches;
const isPortrait = () => window.matchMedia("(orientation: portrait)").matches;
type LockableOrientation = ScreenOrientation & { lock?: (o: string) => Promise<void>; unlock?: () => void };

// ---------------------------------------------------------------------------
// Work-order schedule (Gantt). Bars run from start to end and, where Current
// RMS has the phase dates, are split into Setup → Show → De-rig.
// Only visible rows are rendered, so a year view with thousands of jobs stays
// smooth. Bars keep their React key across view/period changes, so moving
// between Week / Month / Quarter / Year animates them into their new place.
// ---------------------------------------------------------------------------

type View = "week" | "month" | "quarter" | "year";
type GroupBy = "none" | "country" | "owner";

interface GanttItem {
  id: number; number: string | null; subject: string | null; member_name: string | null;
  owner_name: string | null; delivery_country: string | null; venue: string | null;
  starts_at: string; ends_at: string;
  show_starts_at: string | null; takedown_starts_at: string | null;
}
interface GanttData {
  from: string; to: string; startAt: string; endAt: string;
  today: string; now: string; items: GanttItem[];
}

const VIEWS: Array<{ id: View; label: string }> = [
  { id: "week", label: "Week" }, { id: "month", label: "Month" },
  { id: "quarter", label: "Quarter" }, { id: "year", label: "Year" },
];
const ROW_H = 40;
const VIEWPORT_H = 520;
const OVERSCAN = 8;

// ---- calendar-day arithmetic on "YYYY-MM-DD" keys (pure calendar, no zone) ----
const toDate = (k: string) => new Date(`${k}T00:00:00Z`);
const toKey = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (k: string, n: number) => { const d = toDate(k); d.setUTCDate(d.getUTCDate() + n); return toKey(d); };
const daysBetween = (a: string, b: string) => Math.round((toDate(b).getTime() - toDate(a).getTime()) / 86_400_000);
const fmt = (k: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...o }).format(toDate(k));

/** Today in the operating timezone (the same zone the rest of the app displays in). */
function localToday(): string {
  const zone = localStorage.getItem("currentrms.timeZone") || Intl.DateTimeFormat().resolvedOptions().timeZone;
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

/** Window [from, to] (inclusive days) for a view around an anchor day. */
function windowFor(view: View, anchor: string): { from: string; to: string } {
  const d = toDate(anchor);
  const y = d.getUTCFullYear(), m = d.getUTCMonth();
  if (view === "week") {
    const monday = addDays(anchor, -((d.getUTCDay() + 6) % 7));
    return { from: monday, to: addDays(monday, 6) };
  }
  if (view === "month") return { from: toKey(new Date(Date.UTC(y, m, 1))), to: toKey(new Date(Date.UTC(y, m + 1, 0))) };
  if (view === "quarter") {
    const q = Math.floor(m / 3) * 3;
    return { from: toKey(new Date(Date.UTC(y, q, 1))), to: toKey(new Date(Date.UTC(y, q + 3, 0))) };
  }
  return { from: `${y}-01-01`, to: `${y}-12-31` };
}

/** Anchor for the previous / next period. */
function shift(view: View, anchor: string, dir: -1 | 1): string {
  const d = toDate(anchor);
  if (view === "week") return addDays(anchor, 7 * dir);
  const months = view === "month" ? 1 : view === "quarter" ? 3 : 12;
  return toKey(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months * dir, 1)));
}

function titleFor(view: View, from: string, to: string): string {
  if (view === "week") {
    const sameMonth = from.slice(0, 7) === to.slice(0, 7);
    return `${fmt(from, sameMonth ? { day: "numeric" } : { day: "numeric", month: "short" })} – ${fmt(to, { day: "numeric", month: "short", year: "numeric" })}`;
  }
  if (view === "month") return fmt(from, { month: "long", year: "numeric" });
  if (view === "quarter") return `Q${Math.floor(toDate(from).getUTCMonth() / 3) + 1} ${from.slice(0, 4)}`;
  return from.slice(0, 4);
}

interface Cell { key: string; label: string; sub?: string; start: number; span: number; weekend?: boolean; today?: boolean }

/** Two header tiers + the shaded/ruled background columns, in day units. */
function buildScale(view: View, from: string, to: string, today: string): { top: Cell[]; bottom: Cell[]; total: number } {
  const total = daysBetween(from, to) + 1;
  const top: Cell[] = [], bottom: Cell[] = [];
  const pushMonths = (into: Cell[], withYear: boolean) => {
    let i = 0;
    while (i < total) {
      const day = addDays(from, i);
      const d = toDate(day);
      const last = toKey(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)));
      const span = Math.min(total - i, daysBetween(day, last) + 1);
      into.push({ key: `m${day}`, label: fmt(day, withYear ? { month: "long", year: "numeric" } : { month: "short" }), start: i, span });
      i += span;
    }
  };
  if (view === "week" || view === "month") {
    pushMonths(top, true);
    for (let i = 0; i < total; i++) {
      const day = addDays(from, i);
      const dow = toDate(day).getUTCDay();
      bottom.push({
        key: day, start: i, span: 1, weekend: dow === 0 || dow === 6, today: day === today,
        label: view === "week" ? fmt(day, { weekday: "short" }) : String(toDate(day).getUTCDate()),
        sub: view === "week" ? fmt(day, { day: "numeric", month: "short" }) : fmt(day, { weekday: "narrow" }),
      });
    }
  } else if (view === "quarter") {
    pushMonths(top, true);
    // ISO-style weeks starting Monday; partial weeks at the edges.
    let i = 0;
    while (i < total) {
      const day = addDays(from, i);
      const toSunday = (7 - ((toDate(day).getUTCDay() + 6) % 7)) % 7;
      const span = Math.min(total - i, toSunday + 1);
      const containsToday = today >= day && today <= addDays(day, span - 1);
      bottom.push({ key: `w${day}`, label: fmt(day, { day: "numeric", month: "short" }), sub: `W${isoWeek(day)}`, start: i, span, today: containsToday });
      i += span;
    }
  } else {
    top.push({ key: `y${from}`, label: from.slice(0, 4), start: 0, span: total });
    pushMonths(bottom, false);
    for (const c of bottom) c.today = today.slice(0, 7) === addDays(from, c.start).slice(0, 7);
  }
  return { top, bottom, total };
}

function isoWeek(day: string): number {
  const d = toDate(day);
  const thursday = new Date(d); thursday.setUTCDate(d.getUTCDate() + 3 - ((d.getUTCDay() + 6) % 7));
  const firstThursday = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((thursday.getTime() - firstThursday.getTime()) / 86_400_000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
}

/** Bar segments (fractions of the window) for one job. */
function segmentsFor(it: GanttItem, startMs: number, endMs: number) {
  const span = endMs - startMs;
  const frac = (iso: string) => Math.min(1, Math.max(0, (Date.parse(iso) - startMs) / span));
  const s = Date.parse(it.starts_at), e = Date.parse(it.ends_at);
  const inside = (iso: string | null) => iso != null && Date.parse(iso) > s && Date.parse(iso) < e;
  const show = inside(it.show_starts_at) ? it.show_starts_at! : null;
  const derig = inside(it.takedown_starts_at) && (!show || Date.parse(it.takedown_starts_at!) > Date.parse(show)) ? it.takedown_starts_at! : null;
  const points: Array<{ at: string; phase: "setup" | "show" | "derig" | "scheduled" }> = [];
  if (show) {
    points.push({ at: it.starts_at, phase: "setup" }, { at: show, phase: "show" });
    if (derig) points.push({ at: derig, phase: "derig" });
  } else if (derig) {
    points.push({ at: it.starts_at, phase: "show" }, { at: derig, phase: "derig" });
  } else {
    points.push({ at: it.starts_at, phase: "scheduled" });
  }
  const left = frac(it.starts_at), right = frac(it.ends_at);
  const width = Math.max(right - left, 0);
  const segs = points.map((p, i) => {
    const a = frac(p.at), b = i + 1 < points.length ? frac(points[i + 1].at) : right;
    return { phase: p.phase, share: width > 0 ? Math.max(0, b - a) / width : 1 };
  }).filter((x) => x.share > 0.0005);
  return { left, width, segs, clippedStart: s < startMs, clippedEnd: e > endMs };
}


type Row =
  | { kind: "group"; key: string; label: string; count: number; collapsed: boolean }
  | { kind: "job"; key: string; item: GanttItem; index: number };

export default function WorkOrderGantt({ user }: { user?: AuthUser }) {
  const [view, setView] = usePreference<View>("gantt.view", "month");
  const [groupBy, setGroupBy] = usePreference<GroupBy>("gantt.groupBy", "none");
  const [anchor, setAnchor] = useState(localToday);
  const [search, setSearch] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [data, setData] = useState<GanttData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const [hover, setHover] = useState<{ item: GanttItem; x: number; y: number } | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const [full, setFull] = useState<FullMode>("off");
  const [rotated, setRotated] = useState(false);
  const [viewH, setViewH] = useState(VIEWPORT_H);
  // True when the phone accepted the landscape lock (then no 90° turn needed).
  const lockedRef = useRef(false);

  async function enterFull() {
    const el = cardRef.current;
    if (!el) return;
    // Fill the window at once; upgrade to browser full screen if it agrees.
    // (Some browsers never settle the request, so nothing waits on it.)
    setFull("overlay");
    lockedRef.current = false;
    const withTimeout = <T,>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error("timeout")), 1500))]);
    try {
      if (el.requestFullscreen) { await withTimeout(el.requestFullscreen({ navigationUI: "hide" })); setFull("native"); }
    } catch { /* iPhone / embedded: stay as the overlay */ }
    if (isPhone()) {
      try { await withTimeout((screen.orientation as LockableOrientation).lock?.("landscape") ?? Promise.reject(new Error("no lock"))); lockedRef.current = true; } catch { /* not allowed */ }
      setRotated(!lockedRef.current && isPortrait());
    }
  }
  function exitFull() {
    try { (screen.orientation as LockableOrientation).unlock?.(); } catch { /* ignore */ }
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    setFull("off"); setRotated(false);
  }
  // Leaving native full screen with the browser's own Esc / back gesture.
  useEffect(() => {
    const onChange = () => { if (!document.fullscreenElement && full === "native") { setFull("off"); setRotated(false); } };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [full]);
  // Overlay mode: Esc closes it (unless a job panel is open on top), and the
  // page behind doesn't scroll. Turning the phone re-checks the 90° rotation.
  useEffect(() => {
    if (full === "off") return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && full === "overlay" && !document.querySelector(".drawer-backdrop")) exitFull(); };
    // Held upright → turn the chart; turned sideways by hand → no turn needed.
    const onTurn = () => window.setTimeout(() => setRotated(isPhone() && !lockedRef.current && isPortrait()), 150);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKey);
    window.addEventListener("orientationchange", onTurn);
    return () => { document.body.style.overflow = prev; document.removeEventListener("keydown", onKey); window.removeEventListener("orientationchange", onTurn); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [full]);
  // Rows actually visible = the body's real height (taller in full screen).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setViewH(el.clientHeight || VIEWPORT_H));
    ro.observe(el);
    return () => ro.disconnect();
  }, [full, rotated]);

  const win = useMemo(() => windowFor(view, anchor), [view, anchor]);

  useEffect(() => {
    let alive = true;
    setLoading(true); setError(null);
    api<GanttData>(`/gantt?from=${win.from}&to=${win.to}`)
      .then((d) => { if (alive) setData(d); })
      .catch((e: unknown) => { if (alive) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [win.from, win.to]);

  // The window actually drawn is the one the data belongs to, so bars and
  // header always agree; while a new period loads the old one stays on screen.
  const shown = data ?? { from: win.from, to: win.to, startAt: "", endAt: "", today: localToday(), now: new Date().toISOString(), items: [] };
  const scale = useMemo(() => buildScale(view, shown.from, shown.to, shown.today), [view, shown.from, shown.to, shown.today]);
  const startMs = shown.startAt ? Date.parse(shown.startAt) : toDate(shown.from).getTime();
  const endMs = shown.endAt ? Date.parse(shown.endAt) : toDate(addDays(shown.to, 1)).getTime();
  const nowFrac = (Date.parse(shown.now) - startMs) / (endMs - startMs);

  const rows: Row[] = useMemo(() => {
    const q = search.trim().toLowerCase();
    const items = (data?.items ?? []).filter((it) => !q || [it.number, it.subject, it.member_name, it.venue, it.owner_name, it.delivery_country]
      .some((v) => String(v ?? "").toLowerCase().includes(q)));
    if (groupBy === "none") return items.map((item, index) => ({ kind: "job", key: `j${item.id}`, item, index }));
    const groups = new Map<string, GanttItem[]>();
    for (const it of items) {
      const g = (groupBy === "country" ? it.delivery_country : it.owner_name) || (groupBy === "country" ? "No country" : "No owner");
      const list = groups.get(g); if (list) list.push(it); else groups.set(g, [it]);
    }
    const out: Row[] = [];
    let index = 0;
    for (const [label, list] of [...groups.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))) {
      const isCollapsed = collapsed.has(label);
      out.push({ kind: "group", key: `g${label}`, label, count: list.length, collapsed: isCollapsed });
      if (!isCollapsed) for (const item of list) out.push({ kind: "job", key: `j${item.id}`, item, index: index++ });
    }
    return out;
  }, [data, search, groupBy, collapsed]);

  const jobCount = rows.filter((r) => r.kind === "job").length + rows.filter((r) => r.kind === "group" && r.collapsed)
    .reduce((s, r) => s + (r.kind === "group" ? r.count : 0), 0);
  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
  const last = Math.min(rows.length, Math.ceil((scrollTop + viewH) / ROW_H) + OVERSCAN);
  const visible = rows.slice(first, last);

  // New period, view or grouping: if the period contains today, open at the
  // jobs starting from the last 24 h onwards (in a quarter that can be
  // hundreds of rows down; rows are in start order, so long jobs already
  // running sit just above). Otherwise start at the top.
  useEffect(() => {
    const now = data?.now ?? new Date().toISOString();
    const inPeriod = data && data.startAt <= now && now < data.endAt;
    const since = new Date(Date.parse(now) - 86_400_000).toISOString();
    const idx = inPeriod ? rows.findIndex((r) => r.kind === "job" && r.item.starts_at >= since) : -1;
    // Keep the group header visible when grouping.
    const target = idx > 0 ? Math.max(0, (idx - (rows[idx - 1]?.kind === "group" ? 1 : 0)) * ROW_H - ROW_H) : 0;
    scrollRef.current?.scrollTo({ top: target });
    setScrollTop(target);
    // Only on period/grouping changes, not on every search keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.from, data?.to, groupBy]);

  const go = (dir: -1 | 1) => setAnchor((a) => shift(view, a, dir));
  const toggleGroup = (label: string) => setCollapsed((s) => {
    const next = new Set(s); if (next.has(label)) next.delete(label); else next.add(label); return next;
  });

  return (
    <section ref={cardRef} aria-label="Work order schedule"
      className={`card gantt-card ${full !== "off" ? "gantt-full" : ""} ${rotated ? "gantt-rotated" : ""}`}>
      <div className="card-head gantt-head">
        <div>
          <h2>Work order schedule</h2>
          <span className="muted">Each bar runs from the job's start to its end · Setup → Show → De-rig where known</span>
        </div>
        <div className="gantt-views" role="tablist" aria-label="Timeline scale">
          {VIEWS.map((v) => (
            <button key={v.id} role="tab" aria-selected={view === v.id}
              className={`gantt-view ${view === v.id ? "active" : ""}`} onClick={() => setView(v.id)}>{v.label}</button>
          ))}
        </div>
        {full === "off" ? (
          <button type="button" className="btn small gantt-expand" onClick={() => void enterFull()}
            title="Full screen (landscape on phones)" aria-label="Open the schedule full screen">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>
            <span>Full screen</span>
          </button>
        ) : (
          <CloseButton onClick={exitFull} label="Exit full screen" />
        )}
      </div>

      <div className="gantt-toolbar">
        <div className="gantt-nav">
          <button className="btn small" onClick={() => go(-1)} aria-label="Previous period">‹</button>
          <button className="btn small" onClick={() => setAnchor(localToday())}>Today</button>
          <button className="btn small" onClick={() => go(1)} aria-label="Next period">›</button>
          <strong className="gantt-title" key={`${view}${win.from}`}>{titleFor(view, win.from, win.to)}</strong>
          {loading && <span className="gantt-loading" aria-live="polite">Loading…</span>}
        </div>
        <div className="gantt-filters">
          <input type="search" placeholder="Find job, customer, venue…" value={search}
            onChange={(e) => setSearch(e.target.value)} aria-label="Filter work orders" />
          <label className="inline-select">Group
            <select value={groupBy} onChange={(e) => { setGroupBy(e.target.value as GroupBy); setCollapsed(new Set()); }}>
              <option value="none">None</option><option value="country">Country</option><option value="owner">Owner</option>
            </select>
          </label>
          <span className="gantt-count">{jobCount.toLocaleString()} work order{jobCount === 1 ? "" : "s"}</span>
        </div>
      </div>

      {error ? <p className="error-box" style={{ margin: 16 }}>{error}</p> : (
        <div className={`gantt view-${view}`} style={{ "--days": scale.total } as CSSProperties}>
          {/* Header: label column + two time tiers */}
          <div className="gantt-header">
            <div className="gantt-label-head">Job</div>
            <div className="gantt-scale">
              <div className="gantt-tier top">
                {scale.top.map((c) => (
                  <div key={c.key} className="gantt-cell" style={cellStyle(c, scale.total)}>{c.label}</div>
                ))}
              </div>
              <div className="gantt-tier bottom">
                {scale.bottom.map((c) => (
                  <div key={c.key} className={`gantt-cell ${c.weekend ? "weekend" : ""} ${c.today ? "today" : ""}`} style={cellStyle(c, scale.total)}>
                    <span>{c.label}</span>{c.sub && <small>{c.sub}</small>}
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="gantt-body" ref={scrollRef} style={full === "off" ? { maxHeight: VIEWPORT_H } : undefined}
            onScroll={(e) => { setScrollTop(e.currentTarget.scrollTop); setHover(null); }}>
            <div className="gantt-canvas" style={{ height: Math.max(rows.length * ROW_H, 160) }}>
              {/* Background columns (weekends, today) and the today line */}
              <div className="gantt-grid" aria-hidden="true">
                {scale.bottom.map((c) => (
                  <div key={c.key} className={`gantt-col ${c.weekend ? "weekend" : ""} ${c.today ? "today" : ""}`} style={cellStyle(c, scale.total)} />
                ))}
                {nowFrac >= 0 && nowFrac <= 1 && (
                  <div className="gantt-now" style={{ left: `${nowFrac * 100}%` }}><span>Today</span></div>
                )}
              </div>

              {rows.length === 0 && !loading && (
                <div className="gantt-empty">{search ? "No work orders match your search." : "No work orders in this period."}</div>
              )}

              {visible.map((row, i) => {
                const top = (first + i) * ROW_H;
                if (row.kind === "group") {
                  return (
                    <button key={row.key} className="gantt-row gantt-group" style={{ transform: `translateY(${top}px)` }}
                      onClick={() => toggleGroup(row.label)} aria-expanded={!row.collapsed}>
                      <span className="gantt-label"><span className={`chev ${row.collapsed ? "" : "open"}`}>▸</span>
                        <strong>{row.label}</strong><span className="muted">{row.count}</span></span>
                    </button>
                  );
                }
                const it = row.item;
                const bar = segmentsFor(it, startMs, endMs);
                const delay = Math.min(row.index % 40, 24) * 18;
                return (
                  <div key={row.key} className="gantt-row" style={{ transform: `translateY(${top}px)` }}>
                    <button className="gantt-label" onClick={() => setOpenId(it.id)} title={it.subject ?? undefined}>
                      <code>{it.number ?? `#${it.id}`}</code>
                      <span className="gantt-label-text">
                        <span className="gantt-subject">{it.subject ?? "Untitled job"}</span>
                        <small>{[it.member_name, it.delivery_country].filter(Boolean).join(" · ") || "—"}</small>
                      </span>
                    </button>
                    <div className="gantt-track">
                      <button
                        className={`gantt-bar ${bar.clippedStart ? "clip-start" : ""} ${bar.clippedEnd ? "clip-end" : ""}`}
                        style={{ left: `${bar.left * 100}%`, width: `max(${bar.width * 100}%, 6px)`, animationDelay: `${delay}ms` }}
                        onClick={() => setOpenId(it.id)}
                        onMouseEnter={(e) => setHover({ item: it, x: e.clientX, y: e.clientY })}
                        onMouseMove={(e) => setHover({ item: it, x: e.clientX, y: e.clientY })}
                        onMouseLeave={() => setHover(null)}
                        onFocus={(e) => { const r = e.currentTarget.getBoundingClientRect(); setHover({ item: it, x: r.left + 12, y: r.bottom }); }}
                        onBlur={() => setHover(null)}
                        aria-label={`${it.number ?? ""} ${it.subject ?? ""}, ${dateTime(it.starts_at)} to ${dateTime(it.ends_at)}`}>
                        {bar.segs.map((s, k) => (
                          <span key={k} className={`gantt-seg ${s.phase}`} style={{ flexGrow: s.share }} />
                        ))}
                        {/* Only where it fits (~6% of the timeline ≈ 50px); otherwise it reads as "Q06…". */}
                        {bar.width >= 0.06 && <span className="gantt-bar-label">{it.number ?? ""}</span>}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="gantt-legend">
            <span><i className="gantt-seg setup" /> Setup</span>
            <span><i className="gantt-seg show" /> Show</span>
            <span><i className="gantt-seg derig" /> De-rig</span>
            <span><i className="gantt-seg scheduled" /> Dates only</span>
            <span><i className="gantt-now-key" /> Today</span>
            <span className="muted">Click a bar for the full job.</span>
          </div>
        </div>
      )}

      {hover && !rotated && <GanttTooltip item={hover.item} x={hover.x} y={hover.y} />}
      {user && <OpportunityDrawer id={openId} user={user} onClose={() => setOpenId(null)} />}
    </section>
  );
}

function cellStyle(c: Cell, total: number): CSSProperties {
  return { left: `${(c.start / total) * 100}%`, width: `${(c.span / total) * 100}%` };
}

function GanttTooltip({ item, x, y }: { item: GanttItem; x: number; y: number }) {
  const days = Math.max(1, Math.round((Date.parse(item.ends_at) - Date.parse(item.starts_at)) / 86_400_000));
  const lines: Array<[string, string]> = [["Starts", dateTime(item.starts_at)]];
  if (item.show_starts_at) lines.push(["Show", dateTime(item.show_starts_at)]);
  if (item.takedown_starts_at) lines.push(["De-rig", dateTime(item.takedown_starts_at)]);
  lines.push(["Ends", dateTime(item.ends_at)]);
  // Keep the card on screen.
  const left = Math.min(x + 14, window.innerWidth - 300);
  const top = y + 16 + 190 > window.innerHeight ? y - 200 : y + 16;
  return (
    <div className="gantt-tooltip" style={{ left, top }} role="tooltip">
      <div className="gantt-tooltip-head"><code>{item.number}</code><span>{days} day{days === 1 ? "" : "s"}</span></div>
      <strong>{item.subject ?? "Untitled job"}</strong>
      <span className="muted">{[item.member_name, item.venue, item.delivery_country].filter(Boolean).join(" · ")}</span>
      <dl>{lines.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {item.owner_name && <span className="muted">Owner: {item.owner_name}</span>}
    </div>
  );
}

