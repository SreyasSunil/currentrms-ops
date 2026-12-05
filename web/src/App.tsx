import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import { api, post, del, getToken, setToken, canManage, canSeeValues, canSeeSales, type AuthUser } from "./api";
const RulesPage = lazy(() => import("./RulesPage"));
const AdminPage = lazy(() => import("./AdminPage"));
const Login = lazy(() => import("./Login"));
import Icon from "./Icon";
import Drawer from "./Drawer";
import Lightbox from "./Lightbox";
import { useDebounced, announce, usePreference } from "./hooks";
import { DataTable, apiPageSize } from "./DataTable";
import DateRange from "./DateRange";
import MultiSelect from "./MultiSelect";
import Toggle from "./Toggle";
import type { Opportunity, Page, Notification, Meta, ColumnDef, SyncStatus, SyncStatusRun, ItemsCoverage } from "./types";
import { progressOf } from "./types";
import { ItemsCoverageNote, GlobalItemsCoverageNote } from "./CoverageNote";
import OpportunityDrawer from "./OpportunityDetail";
import WorkOrderGantt from "./Gantt";
import SalesPage, { SalesSnapshot } from "./SalesPage";
import { AboutDialog, SrCredit } from "./brand";
import { Toaster, toast } from "./experience/Toast";
import BackToTop from "./experience/BackToTop";
import { useShortcuts, ShortcutsHelp } from "./experience/Shortcuts";
import Welcome, { useCountUp } from "./experience/Welcome";
import { useNavTooltip } from "./experience/NavTooltip";
import { markAppReady } from "./experience/bootSignal";
import { readRoute, writeRoute } from "./route";
import CloseButton from "./CloseButton";
import { date, dateTime, money, ago, isMoneyVisible, setMoneyVisible, setDisplayTimeZone } from "./types";
import {
  SkeletonText, SkeletonMetrics, SkeletonChart, SkeletonDonut,
  SkeletonTable, SkeletonCard, SkeletonList, SkeletonControls, Spinner,
} from "./Skeleton";

const BASE_NAV = [
  "Dashboard", "Opportunities", "Work Orders", "Upcoming Jobs", "Product Monitoring",
  "Product Groups", "Monitoring Rules", "Notifications", "Synchronization Logs", "Settings",
] as const;
type PageName = (typeof BASE_NAV)[number] | "Admin" | "Sales";

/** KPI number that counts up when it first appears or changes. */
function CountUp({ value }: { value: number }) {
  return <>{useCountUp(value).toLocaleString()}</>;
}

/** What each section is for — shown as the sidebar tooltip. */
const NAV_HELP: Record<string, string> = {
  Sales: "Order and quotation values: trends, salespeople, customers, product groups and countries",
  Dashboard: "Today at a glance: KPIs, the work order schedule, values and what's coming up",
  Opportunities: "Every quotation and order you can see — search, filter, sort and export",
  "Work Orders": "Confirmed jobs only (Order stage)",
  "Upcoming Jobs": "Jobs starting today, tomorrow, this week or the next 30 days",
  "Product Monitoring": "Your equipment catalogue and which jobs use each item",
  "Product Groups": "Departments / product groups and how much they are used",
  "Monitoring Rules": "Automatic checks that watch for jobs you care about",
  Notifications: "Alerts raised when a rule finds new jobs",
  "Synchronization Logs": "History of data pulls from Current RMS",
  Settings: "Connection status and synchronisation",
  Admin: "Users, roles and data visibility",
};


type SortDir = "asc" | "desc" | null;
interface SortState { key: string | null; dir: SortDir }
// Must match SORT_COLUMNS in server/src/api/routes.ts. A column whose field is
// missing here silently sorted by start date instead (products have none, so
// e.g. "Times used" didn't sort at all).
const SORT_FIELDS = new Set([
  "id", "number", "subject", "state", "starts_at", "ends_at", "setup_starts_at",
  "charge_total", "member_name", "project_name", "crm_updated_at", "duration_minutes",
  "owner_name", "delivery_country", "venue", "reference", "chargeable_days", "currency",
  // product catalogue
  "name", "barcode", "description", "active", "stock_method", "allowed_stock_type",
  "group_name", "times_used", "recent_jobs", "last_used_at", "replacement_charge", "weight",
]);
/** Display column → the field the server sorts by (identity when not listed). */
const COLUMN_SORT: Record<string, string> = {
  state_name: "state", stock_method_name: "stock_method", stock_type_name: "allowed_stock_type",
};
function apiSort(key: string | null): string {
  if (!key) return "starts_at";
  const mapped = COLUMN_SORT[key] ?? key;
  return SORT_FIELDS.has(mapped) ? mapped : "starts_at";
}
function appendSort(qs: URLSearchParams, sort: SortState) {
  qs.set("sort", apiSort(sort.key));
  qs.set("order", sort.dir ?? "asc");
}
/** List default until the user sorts a column: upcoming jobs first, then the most recent past ones. */
const UPCOMING_FIRST: SortState = { key: null, dir: null };
function appendListSort(qs: URLSearchParams, sort: SortState) {
  if (sort.key == null || sort.dir == null) qs.set("sort", "upcoming");
  else appendSort(qs, sort);
}


// ---------------------------------------------------------------------------
// Shared UI
// ---------------------------------------------------------------------------
function Card({ title, children, actions, sub }: {
  title?: string; sub?: string; children: ReactNode; actions?: ReactNode;
}) {
  return (
    <section className="card">
      {(title || actions) && (
        <div className="card-head">
          <div><h2>{title}</h2>{sub && <p className="muted">{sub}</p>}</div>
          {actions && <div className="card-actions">{actions}</div>}
        </div>
      )}
      <div className="card-body">{children}</div>
    </section>
  );
}
function Empty({ text, hint }: { text: string; hint?: string }) {
  return <div className="empty"><div className="empty-icon">◌</div><p>{text}</p>{hint && <small>{hint}</small>}</div>;
}
function ErrorBox({ message }: { message: string }) { return <div className="error-box">⚠ {message}</div>; }
/** Columns shared by Opportunities / Work Orders / Upcoming Jobs. */
function opportunityColumns(user?: AuthUser): ColumnDef<Opportunity>[] {
  const isAdmin = user?.role === "super_admin" || user?.role === "admin";
  return [
    { key: "number", label: "Opportunity number", render: (r) =>
      r.number ? <code>{r.number}</code> : (isAdmin ? <code>#{r.id}</code> : "—") },
    { key: "subject", label: "Subject" },
    { key: "member_name", label: "Customer" },
    { key: "state_name", label: "Stage", render: (r) => <span className="chip">{r.state_name ?? "Unknown"}</span> },
    { key: "starts_at", label: "Starts", render: (r) => dateTime(r.starts_at) },
    { key: "ends_at", label: "Ends", render: (r) => dateTime(r.ends_at) },
    ...(canSeeValues(user) ? [{ key: "charge_total", label: "Value", render: (r: Opportunity) => money(r.charge_total, r.currency ?? "AED") } as ColumnDef<Opportunity>] : []),
    { key: "delivery_country", label: "Delivery country", optional: true, render: (r) => r.delivery_country ?? "—" },
    { key: "venue", label: "Venue details", optional: true, render: (r) => r.venue ?? r.venue_name ?? "—" },
    { key: "setup_starts_at", label: "Setup start date", optional: true, render: (r) => dateTime(r.setup_starts_at) },
    { key: "owner_name", label: "Owner", optional: true, render: (r) => r.owner_name ?? (r.owned_by != null && isAdmin ? `#${r.owned_by}` : "—") },
    ...(isAdmin ? [{ key: "id", label: "Opportunity ID", optional: true, render: (r: Opportunity) => <code>{r.id}</code> } as ColumnDef<Opportunity>] : []),
    { key: "reference", label: "Reference", optional: true },
    { key: "chargeable_days", label: "Chargeable days", optional: true },
    { key: "currency", label: "Currency", optional: true },
  ];
}

function useLoad<T>(loader: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setLoading(true); setError(null);
    loader().then((d) => { if (!cancelled) setData(d); })
      .catch((e: unknown) => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);
  // Stable identity: callers list `reload` in effect deps (e.g. Settings polling).
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { data, error, loading, reload };
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------
function DashboardPage({ go, user }: { go: (p: PageName) => void; user?: AuthUser }) {
  const [pageSize, setPageSize] = usePreference<number>("dashboard.pageSize", 25);
  const [sort, setSort] = useState<SortState>({ key: "starts_at", dir: "asc" });
  const [openId, setOpenId] = useState<number | null>(null);
  const [scope, setScope] = useState("this_year");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const qs = new URLSearchParams({ scope, pageSize: String(apiPageSize(pageSize)) });
  appendSort(qs, sort);
  if (scope === "custom" && from && to) { qs.set("from", from); qs.set("to", to); }
  // Reload whenever the request itself changes. (A hand-kept dependency list
  // missed pageSize here — Rows changed the dropdown but fetched nothing.)
  const dashboardUrl = `/dashboard?${qs}`;
  const { data, error, loading, reload } = useLoad(
    () => api<DashboardData>(dashboardUrl), [dashboardUrl],
  );
  if (loading && !data) return (
    <div className="stack fade-in">
      <SkeletonCard height={44}><SkeletonControls fields={3} /></SkeletonCard>
      <SkeletonMetrics />
      <div className="grid-2">
        <SkeletonCard title="Opportunities by state"><SkeletonChart /></SkeletonCard>
        <SkeletonCard title="Jobs by delivery country"><SkeletonDonut /></SkeletonCard>
      </div>
      <SkeletonCard title="Coming up next"><SkeletonTable rows={5} columns={5} /></SkeletonCard>
    </div>
  );
  if (error) return <ErrorBox message={error} />;
  if (!data) return null;
  const k = data.kpis;
  const isAdmin = user?.role === "super_admin" || user?.role === "admin";
  // Counts by state only — Current RMS status (Open/Provisional/…) is not reliable.
  const metrics: Array<{ label: string; value: ReactNode; tone: string; title?: string }> = [
    { label: "Total opportunities", value: k.totalOpportunities, tone: "blue" },
    { label: "Work orders", value: k.workOrders, tone: "purple" },
    { label: "Quotations", value: k.quotations, tone: "green" },
    { label: "Upcoming jobs", value: k.upcomingCount, tone: "amber" },
  ];
  const showValues = canSeeValues(user) && k.valueByCurrency != null;
  const upcomingColumns: ColumnDef<Opportunity>[] = [
    { key: "number", label: "Opportunity number", render: (r) => r.number ? <code>{r.number}</code> : (isAdmin ? <code>#{r.id}</code> : "—") },
    { key: "subject", label: "Subject" },
    { key: "member_name", label: "Customer" },
    { key: "state_name", label: "Stage", render: (r) => <span className="chip">{r.state_name ?? "Unknown"}</span> },
    { key: "starts_at", label: "Starts", render: (r) => date(r.starts_at) },
  ];
  const scopeName: Record<string, string> = {
    all: "across all dates", this_year: "this year", this_month: "this month", today: "today",
    next_7_days: "in the next 7 days", next_30_days: "in the next 30 days", this_week: "this week", custom: "in this range",
  };
  const summary = `${k.workOrders.toLocaleString()} work orders and ${k.quotations.toLocaleString()} quotations ${scopeName[scope] ?? "in view"} — `
    + `${k.upcomingCount.toLocaleString()} of them still to start.`;
  return (
    <div className="stack">
      {user && <Welcome user={user} summary={summary} actions={[
        { icon: "🗓", label: "Jobs starting soon", hint: "Upcoming jobs, next 30 days", onClick: () => go("Upcoming Jobs") },
        { icon: "✅", label: "Work orders", hint: "Confirmed jobs, soonest first", onClick: () => go("Work Orders") },
        { icon: "🔔", label: "Notifications", hint: "What your rules found", onClick: () => go("Notifications") },
        { icon: "⌨", label: "Keyboard shortcuts", hint: "Press ? anywhere", onClick: () => window.dispatchEvent(new Event("shortcuts:open")) },
      ]} />}
      <div className="card">
        <div className="card-body timeframe-bar">
          <span className="timeframe-label">Viewing</span>
          <select value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="all">All time</option>
            <option value="this_year">This year (default)</option>
            <option value="this_month">This month</option>
            <option value="today">Today</option>
            <option value="next_7_days">Next 7 days</option>
            <option value="next_30_days">Next 30 days</option>
            <option value="this_week">This week</option>
            <option value="custom">Custom range…</option>
          </select>
          {scope === "custom" && (
            <DateRange value={{ from, to }} compact
              onChange={(r) => { setFrom(r.from); setTo(r.to); }} />
          )}
          <span className="muted timeframe-range">
            {!data.range.from && !data.range.to ? "All dates" : `${dayLabel(data.range.from)} → ${dayLabel(data.range.to)}`}
          </span>
          <button className="btn small" onClick={reload}>Refresh</button>
        </div>
      </div>

      {k.totalOpportunities === 0 && (
        <div className="banner">
          <strong>No data in this timeframe.</strong> Try a wider range or ask the super admin to run a sync.
          {canManage(user) && <button className="btn primary small" onClick={async () => { await post("/sync"); go("Settings"); }}>Sync now</button>}
        </div>
      )}
      <div className="metrics">
        {metrics.map((m) => <div className={`metric ${m.tone}`} key={m.label} title={m.title}>
          <span className="metric-label">{m.label}</span>
          <span className="metric-value">{typeof m.value === "number" ? <CountUp value={m.value} /> : m.value}</span>
        </div>)}
      </div>
      <ItemsCoverageNote coverage={k.itemsCoverage} />
      {/* Has its own Week/Month/Quarter/Year scale, independent of "Viewing". */}
      {canSeeSales(user) && <SalesSnapshot onOpen={() => go("Sales")} />}
      <WorkOrderGantt user={user} />
      {/* Users who may see values also get the money view, above the state chart. */}
      {showValues && <ValueByCurrencyCard values={k.valueByCurrency!} />}
      <div className="grid-2">
        <Card title="Opportunities by state">
          {data.charts.byState.length ? (
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={data.charts.byState}><XAxis dataKey="name" /><YAxis allowDecimals={false} />
                <Tooltip /><Bar dataKey="count" fill="#2563eb" radius={[4, 4, 0, 0]} /></BarChart>
            </ResponsiveContainer>
          ) : <Empty text="No data to chart" />}
        </Card>
        <Card title="Jobs by delivery country"
          sub={data.charts.byCountry.length ? "Where your jobs are happening" : undefined}>
          {data.charts.byCountry.length ? (
            // A ranked list reads better than a chart here: one country dominates
            // and long names wrapped/overlapped on the axis.
            <ol className="rank-list">
              {data.charts.byCountry.slice(0, 8).map((c) => {
                const max = data.charts.byCountry[0].count || 1;
                const total = data.charts.byCountry.reduce((s, x) => s + x.count, 0) || 1;
                return (
                  <li key={c.name}>
                    <span className="rank-name">{c.name}</span>
                    <span className="rank-bar"><span style={{ width: `${Math.max(2, (c.count / max) * 100)}%` }} /></span>
                    <span className="rank-count">{c.count.toLocaleString()}</span>
                    <span className="rank-pct">{Math.round((c.count / total) * 100)}%</span>
                  </li>
                );
              })}
              {data.charts.byCountry.length > 8 && (
                <li className="rank-more muted">+{data.charts.byCountry.length - 8} more countries</li>
              )}
            </ol>
          ) : <Empty text="No country data" />}
        </Card>
      </div>
      <Card title="Jobs by month" actions={<button className="btn small" onClick={() => go("Opportunities")}>View all</button>}>
        {data.charts.byMonth.length ? (
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={data.charts.byMonth}><XAxis dataKey="name" /><YAxis allowDecimals={false} />
              <Tooltip /><Bar dataKey="count" fill="#0891b2" radius={[4, 4, 0, 0]} /></BarChart>
          </ResponsiveContainer>
        ) : <Empty text="No scheduled dates" />}
      </Card>
      <Card title="Coming up next" actions={<button className="btn small" onClick={() => go("Upcoming Jobs")}>All upcoming</button>}>
        <DataTable tableId="dashboard-upcoming" columns={upcomingColumns}
          rows={data.upcoming} showPicker={false} empty="Nothing scheduled soon."
          pageSize={pageSize} onPageSize={setPageSize}
          sortKey={sort.key} sortDir={sort.dir}
          onSort={(key, dir) => setSort({ key, dir })}
          onRowClick={(r) => setOpenId(r.id)} />
      </Card>
      {user && <OpportunityDrawer id={openId} user={user} onClose={() => setOpenId(null)} />}
    </div>
  );
}

type CurrencyTotal = { currency: string; total: number };

/** 376426249 → "376.4M"; the row already names the currency. */
const compactNumber = (v: number): string =>
  new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(v);

/** "2026-01-01" → "01/01/2026" (day keys from the API, already in the operating timezone). */
const dayLabel = (day: string | null): string => day ? day.split("-").reverse().join("/") : "∞";

/**
 * Work-order vs quotation value per currency, one row each. Jobs are priced in
 * their delivery country's currency, so currencies are never added together.
 */
function ValueByCurrencyCard({ values }: { values: { orders: CurrencyTotal[]; quotations: CurrencyTotal[] } }) {
  const [showAll, setShowAll] = useState(false);
  const rows = useMemo(() => {
    const map = new Map<string, { currency: string; orders: number; quotations: number }>();
    for (const v of values.orders) map.set(v.currency, { currency: v.currency, orders: v.total, quotations: 0 });
    for (const v of values.quotations) {
      const row = map.get(v.currency) ?? { currency: v.currency, orders: 0, quotations: 0 };
      row.quotations = v.total;
      map.set(v.currency, row);
    }
    // Known currencies by size; "Unknown" (venue without a country) always last.
    return Array.from(map.values()).sort((a, b) =>
      (a.currency === "Unknown" ? 1 : 0) - (b.currency === "Unknown" ? 1 : 0)
      || (b.orders + b.quotations) - (a.orders + a.quotations));
  }, [values]);
  const visible = isMoneyVisible();
  const shown = showAll ? rows : rows.slice(0, 5);
  const full = (v: number, c: string) => money(v, c === "Unknown" ? "XXX" : c);
  return (
    <Card title="Value by currency" sub="Work orders and quotations starting in this period">
      {!visible ? (
        <Empty text="Values are hidden" hint="Use the Values switch at the top to show them." />
      ) : rows.length === 0 ? <Empty text="No priced jobs in this period" /> : (
        <>
          <table className="value-table">
            <thead>
              <tr><th>Currency</th><th className="num">Work orders</th><th className="num">Quotations</th><th aria-label="Split" /></tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const sum = r.orders + r.quotations || 1;
                return (
                  <tr key={r.currency}>
                    <td><span className="currency-code">{r.currency === "Unknown" ? "No country" : r.currency}</span></td>
                    <td className="num" title={full(r.orders, r.currency)}>{r.orders ? compactNumber(r.orders) : "—"}</td>
                    <td className="num" title={full(r.quotations, r.currency)}>{r.quotations ? compactNumber(r.quotations) : "—"}</td>
                    <td className="split-cell" title={`${Math.round((r.orders / sum) * 100)}% work orders`}>
                      <span className="split-bar">
                        <span className="split-orders" style={{ width: `${(r.orders / sum) * 100}%` }} />
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="value-foot">
            <span className="legend"><i className="split-orders" /> Work orders <i className="split-quotes" /> Quotations</span>
            {rows.length > 5 && (
              <button className="btn small" onClick={() => setShowAll((s) => !s)}>
                {showAll ? "Show top 5" : `Show all ${rows.length} currencies`}
              </button>
            )}
          </div>
        </>
      )}
    </Card>
  );
}

interface DashboardData {
  range: { scope: string; from: string | null; to: string | null };
  kpis: {
    totalOpportunities: number; workOrders: number; quotations: number; upcomingCount: number;
    /** null when values are hidden for this user. */
    valueByCurrency: { orders: CurrencyTotal[]; quotations: CurrencyTotal[] } | null;
    itemsCoverage: ItemsCoverage; lastSuccessfulSync: string | null;
  };
  charts: {
    byState: Array<{ name: string; count: number }>;
    byCountry: Array<{ name: string; count: number }>;
    byMonth: Array<{ name: string; count: number }>;
  };
  upcoming: Opportunity[];
}

interface FilterOptions {
  states: Array<{ value: number; label: string }>;
  countries: Array<{ code: string | null; name: string | null; count: number }>;
  owners: Array<{ id: number; name: string; count: number }>;
}

function OpportunityTable({ endpoint, title, sub, user, fixedState }: {
  endpoint: string; title: string; sub?: string; user?: AuthUser; fixedState?: number;
}) {
  const [pageSize, setPageSize] = usePreference<number>(`pagesize.${endpoint}`, 25);
  const [sort, setSort] = useState<SortState>(UPCOMING_FIRST);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [state, setState] = useState("");
  const [country, setCountry] = useState("");
  const [owner, setOwner] = useState("");
  const [group, setGroup] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const { data: options } = useLoad(() => api<FilterOptions>("/filters"), []);
  // Already narrowed to the user's own product groups by the server.
  const { data: groupOptions } = useLoad(() => api<ProductGroupOption[]>("/product-groups"), []);

  const debouncedSearch = useDebounced(q, 250);
  useEffect(() => { setSearch(debouncedSearch); setPage(1); }, [debouncedSearch]);

  const filterQs = new URLSearchParams();
  if (search) filterQs.set("q", search);
  const chosenState = fixedState ?? (state ? Number(state) : null);
  if (chosenState != null) filterQs.set("state", String(chosenState));
  if (country) filterQs.set("country", country);
  if (owner) filterQs.set("owner", owner);
  if (group) filterQs.set("group", group);
  if (from) filterQs.set("from", from);
  if (to) filterQs.set("to", to);
  appendListSort(filterQs, sort);
  const qs = new URLSearchParams(filterQs);
  qs.set("page", String(page));
  qs.set("pageSize", String(apiPageSize(pageSize)));

  const listUrl = `${endpoint}?${qs}`;
  const { data, error, loading, reload } = useLoad(
    () => api<Page<Opportunity>>(listUrl), [listUrl],
  );
  /** Export: same filters and sort, every page. */
  const fetchAll = async () => {
    const all = new URLSearchParams(filterQs);
    all.set("page", "1"); all.set("pageSize", "100000");
    return (await api<Page<Opportunity>>(`${endpoint}?${all}`)).items;
  };

  function clear() {
    setQ(""); setSearch(""); setState(""); setCountry(""); setOwner(""); setGroup(""); setFrom(""); setTo(""); setPage(1);
  }

  return (
    <Card title={title} sub={sub} actions={<div className="toolbar">
      <input placeholder="Search ref, subject, customer…" value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") { setPage(1); setSearch(q); } }} />
      <button className="btn" onClick={() => { setPage(1); setSearch(q); }}>Search</button>
      <button className={`btn ${filtersOpen ? "active" : ""}`} onClick={() => setFiltersOpen((v) => !v)}>⚑ Filters</button>
      <button className="btn" onClick={reload}>Refresh</button>
    </div>}>
      {filtersOpen && (
        <div className="filter-bar">
          {fixedState == null && (
            <label>Stage<select value={state} onChange={(e) => { setState(e.target.value); setPage(1); }}>
              <option value="">All stages</option>
              {(options?.states ?? []).map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select></label>
          )}
          <label>Delivery country<select value={country} onChange={(e) => { setCountry(e.target.value); setPage(1); }}>
            <option value="">All countries</option>
            {(options?.countries ?? []).map((c) => <option key={c.code ?? c.name} value={c.code ?? ""}>{c.name} ({c.count})</option>)}
          </select></label>
          <label>Owner<select value={owner} onChange={(e) => { setOwner(e.target.value); setPage(1); }}>
            <option value="">All owners</option>
            {(options?.owners ?? []).map((o) => <option key={o.id} value={o.id}>{o.name} ({o.count})</option>)}
          </select></label>
          <label title="Only jobs whose synced line items include this group">Product group<select value={group} onChange={(e) => { setGroup(e.target.value); setPage(1); }}>
            <option value="">All groups</option>
            {(groupOptions ?? []).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select></label>
          <DateRange value={{ from, to }} compact
            onChange={(r) => { setFrom(r.from); setTo(r.to); setPage(1); }} />
          <button className="btn small" onClick={clear}>Clear all</button>
        </div>
      )}
      {error ? <ErrorBox message={error} /> : (
        <DataTable tableId={endpoint.replace(/[^a-z]/gi, "")} columns={opportunityColumns(user)}
          rows={data?.items ?? []} pagination={data?.pagination} onPage={setPage} loading={loading}
          empty="No opportunities match your filters." pageSize={pageSize} onPageSize={(n) => { setPageSize(n); setPage(1); }}
          sortKey={sort.key} sortDir={sort.dir}
          onSort={(key, dir) => { setSort(key && dir ? { key, dir } : UPCOMING_FIRST); setPage(1); }}
          onRowClick={(r) => setOpenId(r.id)}
          exportName={endpoint.replace(/[^a-z-]/gi, "") || "opportunities"} fetchAllForExport={fetchAll} />
      )}
      {user && <OpportunityDrawer id={openId} user={user} onClose={() => setOpenId(null)} />}
    </Card>
  );
}

function OpportunitiesPage({ user }: { user?: AuthUser }) {
  return <OpportunityTable endpoint="/opportunities" title="All opportunities"
    sub="Only jobs in your visibility scope are shown. Use Filters to narrow by stage, country, owner or date." user={user} />;
}
function WorkOrdersPage({ user }: { user?: AuthUser }) {
  return <OpportunityTable endpoint="/work-orders" title="Work Orders"
    sub="Only Order-state jobs — filter by country, owner or date." user={user} fixedState={3} />;
}

function UpcomingPage({ user }: { user?: AuthUser }) {
  const [pageSize, setPageSize] = usePreference<number>("pagesize.upcoming", 25);
  const [sort, setSort] = useState<SortState>({ key: "starts_at", dir: "asc" });
  const [scope, setScope] = useState("next_30_days");
  const [page, setPage] = useState(1);
  const [includeQuotations, setIncludeQuotations] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const qs = new URLSearchParams({ scope, page: String(page), pageSize: String(apiPageSize(pageSize)) });
  appendSort(qs, sort);
  if (includeQuotations) qs.set("includeQuotations", "true");
  const upcomingUrl = `/upcoming?${qs}`;
  const { data, error, loading } = useLoad(
    () => api<Page<Opportunity> & { range: { from: string | null; to: string | null } }>(upcomingUrl), [upcomingUrl],
  );
  const fetchAll = async () => {
    const all = new URLSearchParams(qs);
    all.set("page", "1"); all.set("pageSize", "100000");
    return (await api<Page<Opportunity>>(`/upcoming?${all}`)).items;
  };
  return (
    <Card title="Upcoming jobs" sub={data ? `Window: ${dayLabel(data.range.from)} → ${dayLabel(data.range.to)}` : undefined}
      actions={<div className="toolbar">
        <Toggle checked={includeQuotations} label="Include quotations"
          description="Show Quotation jobs alongside Work Orders"
          onChange={(v) => { setIncludeQuotations(v); setPage(1); }} />
        <select value={scope} onChange={(e) => { setScope(e.target.value); setPage(1); }}>
          <option value="today">Today</option><option value="tomorrow">Tomorrow</option>
          <option value="next_7_days">Next 7 days</option><option value="next_30_days">Next 30 days</option>
          <option value="this_week">This week</option><option value="next_week">Next week</option>
        </select>
      </div>}>
      {error ? <ErrorBox message={error} /> : (
        <DataTable tableId="upcoming" columns={opportunityColumns(user)} rows={data?.items ?? []}
          pagination={data?.pagination} onPage={setPage} loading={loading} empty="No jobs in this window."
          pageSize={pageSize} onPageSize={(n) => { setPageSize(n); setPage(1); }}
          sortKey={sort.key} sortDir={sort.dir}
          onSort={(key, dir) => { setSort({ key, dir }); setPage(1); }}
          onRowClick={(r) => setOpenId(r.id)} exportName={`upcoming-${scope}`} fetchAllForExport={fetchAll} />
      )}
      {user && <OpportunityDrawer id={openId} user={user} onClose={() => setOpenId(null)} />}
    </Card>
  );
}

interface ProductJob {
  id: number; number: string | null; subject: string | null;
  starts_at: string | null; ends_at: string | null; state_name: string | null;
  status_name: string | null; owner_name: string | null; project_name: string | null;
  member_name: string | null; delivery_country: string | null; quantity: number | null;
}
interface ProductGroupOption { id: number; name: string; product_count: number }

function ProductsPage({ user }: { user?: AuthUser }) {
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<SortState>({ key: "starts_at", dir: "asc" });
  const [pageSize, setPageSize] = usePreference<number>("pagesize.products", 25);
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [group, setGroup] = useState("");
  const [stockMethod, setStockMethod] = useState("");
  const [stockType, setStockType] = useState("");
  const [usage, setUsage] = useState("");
  const [includeInactive, setIncludeInactive] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [openProduct, setOpenProduct] = useState<number | null>(null);
  const [openJob, setOpenJob] = useState<number | null>(null);
  const [productJobs, setProductJobs] = useState<ProductJob[] | null>(null);
  const [jobsLoading, setJobsLoading] = useState(false);
  const [jobsFrom, setJobsFrom] = useState("");
  const [jobsTo, setJobsTo] = useState("");
  const [jobsCountries, setJobsCountries] = useState<string[]>([]);
  const [jobsPageSize, setJobsPageSize] = usePreference<number>("pagesize.productjobs", 25);
  const [lightbox, setLightbox] = useState<{ id: number; name: string } | null>(null);
  const { data: groups } = useLoad(() => api<ProductGroupOption[]>("/product-groups"), []);

  const qs = new URLSearchParams({ page: String(page), pageSize: String(apiPageSize(pageSize)) });
  appendSort(qs, sort);
  if (search) qs.set("q", search);
  if (group) qs.set("group", group);
  if (stockMethod) qs.set("stockMethod", stockMethod);
  if (stockType) qs.set("stockType", stockType);
  if (usage) qs.set("usage", usage);
  if (includeInactive) qs.set("includeInactive", "true");
  // The sort was missing from the old hand-kept dependency list, so clicking a
  // column header on this page never re-fetched; depend on the URL instead.
  const productsUrl = `/products?${qs}`;
  const { data, error, loading, reload } = useLoad(
    () => api<Page<Record<string, unknown>>>(productsUrl), [productsUrl],
  );
  const isAdmin = user?.role === "super_admin" || user?.role === "admin";
  type ProductRow = Record<string, unknown> & { id?: number };

  async function toggleJobs(id: number | undefined) {
    if (!id) return;
    if (openProduct === id) { setOpenProduct(null); setProductJobs(null); return; }
    setOpenProduct(id); setProductJobs(null); setJobsFrom(""); setJobsTo(""); setJobsCountries([]); setJobsLoading(true);
    try { setProductJobs(await api<ProductJob[]>(`/products/${id}/jobs`)); }
    catch { setProductJobs([]); }
    finally { setJobsLoading(false); }
  }
  async function loadJobs(id: number, from = jobsFrom, to = jobsTo, countries = jobsCountries) {
    setJobsLoading(true);
    const qs = new URLSearchParams();
    if (from) qs.set("from", from);
    if (to) qs.set("to", to);
    for (const c of countries) qs.append("country", c);
    try { setProductJobs(await api<ProductJob[]>(`/products/${id}/jobs?${qs}`)); }
    catch { setProductJobs([]); }
    finally { setJobsLoading(false); }
  }

  function clear() {
    setQ(""); setSearch(""); setGroup(""); setStockMethod(""); setStockType("");
    setUsage(""); setIncludeInactive(false); setPage(1);
  }

  const columns: ColumnDef<ProductRow>[] = [
    { key: "image", label: "Image", sortable: false, exportValue: () => null, render: (r) => r.id && r.has_icon ? (
      <button className="thumb-button" onClick={() => setLightbox({
        id: r.id as number, name: String(r.name ?? "Product"),
      })} title="Enlarge image">
        <img className="product-thumb" src={`/api/products/${r.id}/image`}
          alt="" loading="lazy"
          onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = "hidden"; }} />
      </button>
    ) : <span className="product-thumb placeholder" aria-label="No image">▧</span> },
    { key: "name", label: "Product", render: (r) => (
      <button className="link" onClick={() => toggleJobs(r.id as number)}>{String(r.name ?? "—")}</button>
    ) },
    { key: "group_name", label: "Product group" },
    { key: "times_used", label: "Times used" },
    { key: "recent_jobs", label: "Jobs in window" },
    { key: "last_used_at", label: "Last used", render: (r) => dateTime(r.last_used_at as string | null) },
    { key: "barcode", label: "Barcode", optional: true },
    { key: "description", label: "Description", optional: true },
    { key: "stock_method_name", label: "Stock method", optional: true,
      render: (r) => String(r.stock_method_name ?? (r.stock_method != null ? `Code ${r.stock_method}` : "—")) },
    { key: "stock_type_name", label: "Stock type", optional: true,
      render: (r) => String(r.stock_type_name ?? (r.allowed_stock_type != null ? `Code ${r.allowed_stock_type}` : "—")) },
    ...(isAdmin ? [{ key: "replacement_charge", label: "Replacement charge", optional: true,
      render: (r: Record<string, unknown>) => money(r.replacement_charge as number | null) } as ColumnDef<ProductRow>] : []),
    { key: "weight", label: "Weight", optional: true },
    { key: "active", label: "Active", optional: true, render: (r) => r.active ? "Yes" : "No" },
    ...(isAdmin ? [{ key: "id", label: "Product ID", optional: true } as ColumnDef<ProductRow>] : []),
  ];
  const availableCountries = useMemo(() => {
    const set = new Set<string>();
    for (const j of productJobs ?? []) if (j.delivery_country) set.add(j.delivery_country);
    return [...set].sort();
  }, [productJobs]);

  const jobColumns: ColumnDef<ProductJob>[] = [
    { key: "number", label: "Opportunity", render: (j) => <code>{j.number ?? `#${j.id}`}</code> },
    { key: "subject", label: "Subject" },
    { key: "starts_at", label: "Starts", render: (j) => dateTime(j.starts_at) },
    { key: "state_name", label: "Stage" },
    { key: "delivery_country", label: "Delivery country" },
    { key: "quantity", label: "Qty" },
    ...(isAdmin ? [{ key: "id", label: "Opportunity ID", optional: true } as ColumnDef<ProductJob>] : []),
    { key: "ends_at", label: "Ends", optional: true, render: (j) => dateTime(j.ends_at) },
    { key: "owner_name", label: "Owner", optional: true },
    { key: "project_name", label: "Project", optional: true },
    { key: "member_name", label: "Customer", optional: true },
  ];
  return (
    <>
    <GlobalItemsCoverageNote />
    <Card title="Product monitoring"
      sub="Know what equipment you have and which jobs use it — click a product to see those jobs"
      actions={<div className="toolbar">
        <input placeholder="Search products or groups…" value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { setPage(1); setSearch(q); } }} />
        <button className="btn" onClick={() => { setPage(1); setSearch(q); }}>Search</button>
        <button className={`btn ${filtersOpen ? "active" : ""}`} onClick={() => setFiltersOpen((v) => !v)}>⚑ Filters</button>
        <button className="btn" onClick={reload}>Refresh</button>
      </div>}>
      {filtersOpen && (
        <div className="filter-bar">
          <label>Product group<select value={group} onChange={(e) => { setGroup(e.target.value); setPage(1); }}>
            <option value="">All groups</option>
            {(groups ?? []).map((g) => <option key={g.id} value={g.id}>{g.name} ({g.product_count})</option>)}
          </select></label>
          <label>Stock method<select value={stockMethod} onChange={(e) => { setStockMethod(e.target.value); setPage(1); }}>
            <option value="">Any method</option><option value="1">Bulk</option>
            <option value="2">Serialised</option><option value="0">None</option>
          </select></label>
          <label>Stock type<select value={stockType} onChange={(e) => { setStockType(e.target.value); setPage(1); }}>
            <option value="">Any type</option><option value="0">All</option>
            <option value="1">Rental</option><option value="2">Sale</option>
          </select></label>
          <label>Usage<select value={usage} onChange={(e) => { setUsage(e.target.value); setPage(1); }}>
            <option value="">All products</option><option value="used">Used in jobs</option>
            <option value="unused">Never used</option>
          </select></label>
          <div className="filter-search">
            <label htmlFor="product-text-search">Find in name, barcode, description or tags</label>
            <div className="input-with-action">
              <input id="product-text-search" type="search" value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { setPage(1); setSearch(q); } }}
                placeholder="e.g. projector, 12345, cable" />
              <button className="btn small" onClick={() => { setPage(1); setSearch(q); }}>Apply</button>
            </div>
          </div>
          <label>Rows<select value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}>
            <option value={10}>10</option><option value={25}>25</option>
            <option value={50}>50</option><option value={100}>100</option>
          </select></label>
          <label className="check-label"><input type="checkbox" checked={includeInactive}
            onChange={(e) => { setIncludeInactive(e.target.checked); setPage(1); }} /> Include inactive</label>
          <button className="btn small" onClick={clear}>Clear all</button>
        </div>
      )}
      {error ? <ErrorBox message={error} /> : (
        <DataTable tableId="products" columns={columns}
          rows={(data?.items ?? []) as ProductRow[]} pagination={data?.pagination} onPage={setPage}
          loading={loading} empty="No products match your filters."
          pageSize={pageSize} onPageSize={(n) => { setPageSize(n); setPage(1); }}
          sortKey={sort.key} sortDir={sort.dir}
          onSort={(key, dir) => { setSort({ key, dir }); setPage(1); }}
          exportName="products" fetchAllForExport={async () => {
            const all = new URLSearchParams(qs);
            all.set("page", "1"); all.set("pageSize", "100000");
            return (await api<Page<Record<string, unknown>>>(`/products?${all}`)).items as ProductRow[];
          }} />
      )}
      <Drawer
        open={openProduct != null}
        onClose={() => { setOpenProduct(null); setProductJobs(null); }}
        title={String((data?.items ?? []).find((p) => Number(p.id) === openProduct)?.name ?? "Jobs using this product")}
        subtitle="Jobs that use this product — click a job to see its details."
        wide
      >
        <div className="drawer-filter-bar">
          <DateRange value={{ from: jobsFrom, to: jobsTo }} compact
            onChange={(r) => {
              setJobsFrom(r.from); setJobsTo(r.to);
              if (openProduct) void loadJobs(openProduct, r.from, r.to, jobsCountries);
            }} />
          <MultiSelect label="Delivery countries" options={availableCountries}
            selected={jobsCountries}
            onChange={(chosen) => {
              setJobsCountries(chosen);
              if (openProduct) void loadJobs(openProduct, jobsFrom, jobsTo, chosen);
            }} />
          <span className="muted">{productJobs?.length ?? 0} jobs</span>
        </div>
        {jobsLoading ? <SkeletonTable rows={4} columns={6} /> : (
          <>
            <DataTable tableId="product-jobs" columns={jobColumns}
              rows={productJobs ?? []} loading={jobsLoading} dense
              empty="No synced jobs use this product in the selected period."
              pageSize={jobsPageSize} onPageSize={setJobsPageSize}
              onRowClick={(r) => setOpenJob(r.id)} exportName="product-jobs" />
          </>
        )}
      </Drawer>
      {user && <OpportunityDrawer id={openJob} user={user} onClose={() => setOpenJob(null)} />}
      {lightbox && <Lightbox
        src={`/api/products/${lightbox.id}/image`}
        title={lightbox.name}
        onClose={() => setLightbox(null)}
      />}
    </Card>
    </>
  );
}

function ProductGroupsPage() {
  const [pageSize, setPageSize] = usePreference<number>("pagesize.productgroups", 25);
  const { data, error, loading } = useLoad(() => api<Array<Record<string, unknown>>>("/product-groups"), []);
  type Group = Record<string, unknown> & { id?: number };
  const columns: ColumnDef<Group>[] = [
    { key: "name", label: "Group" },
    { key: "product_count", label: "Products" },
    { key: "item_count", label: "Line items used" },
    { key: "description", label: "Description", optional: true },
  ];
  return (
    <>
    <GlobalItemsCoverageNote />
    <Card title="Product groups" sub="Groups are derived from your products and line items">
      {error ? <ErrorBox message={error} /> : (
        <DataTable tableId="productgroups" columns={columns} rows={(data ?? []) as Group[]} exportName="product-groups"
          loading={loading} empty="No product groups synced yet." pageSize={pageSize} onPageSize={setPageSize} />
      )}
    </Card>
    </>
  );
}

/** Short, human label for the signed-in user's access. */
function roleLabel(u: AuthUser): string {
  if (u.role === "super_admin") return "Super Admin";
  if (u.customRoleId != null) return "Custom role";
  return u.role === "admin" ? "Admin" : "Viewer";
}

const NOTIFICATION_TAGS: Record<string, string> = {
  rule_new_match: "New matches", rule_no_longer_matching: "No longer matching", sync_error: "Sync failed",
};

function NotificationsPage({ user }: { user: AuthUser }) {
  const { data, error, loading, reload } = useLoad(() => api<Notification[]>("/notifications?limit=200"), []);
  const [showGone, setShowGone] = usePreference<boolean>("notifications.showNoLongerMatching", false);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [openId, setOpenId] = useState<number | null>(null);
  const changed = () => { reload(); window.dispatchEvent(new Event("notifications:changed")); };
  const all = data ?? [];
  const hiddenCount = all.filter((n) => n.type === "rule_no_longer_matching").length;
  const list = showGone ? all : all.filter((n) => n.type !== "rule_no_longer_matching");
  return (
    <Card title="Notifications"
      sub="Raised when a monitoring rule finds new jobs. Click a job to see its details."
      actions={<div className="toolbar">
        <Toggle checked={showGone} label="Show “no longer matching”"
          description={`${hiddenCount} informational notice${hiddenCount === 1 ? "" : "s"}`}
          onChange={setShowGone} />
        <button className="btn" onClick={async () => { await post("/notifications/read-all"); changed(); toast("All notifications marked read"); }}>Mark all read</button>
      </div>}>
      {loading && !data ? <SkeletonList rows={4} /> : error ? <ErrorBox message={error} /> : (
        <div className="notifications">
          {list.length === 0 ? <Empty text="No notifications." hint="They appear when a rule finds new jobs or a sync fails." /> :
            list.map((n) => {
              const jobs = n.jobs ?? [];
              const isOpen = expanded.has(n.id);
              const shown = isOpen ? jobs : jobs.slice(0, 5);
              return (
                <div className={`notification ${n.read ? "read" : ""}`} key={n.id}>
                  <div className="notification-head">
                    <span className={`tag ${n.type}`}>{NOTIFICATION_TAGS[n.type] ?? n.type.replace(/_/g, " ")}</span>
                    <strong>{n.title}</strong><time title={dateTime(n.created_at)}>{ago(n.created_at)}</time>
                  </div>
                  {jobs.length > 0 ? (
                    <ul className="notification-jobs">
                      {shown.map((j) => (
                        <li key={j.id}>
                          <button className="job-link" onClick={() => setOpenId(j.id)}>
                            <code>{j.number ?? `#${j.id}`}</code>
                            <span className="job-subject">{j.subject ?? "Untitled job"}</span>
                            <span className="muted">{date(j.starts_at)}</span>
                          </button>
                        </li>
                      ))}
                      {(jobs.length > 5 || (n.jobCount ?? 0) > jobs.length) && (
                        <li className="job-more">
                          {jobs.length > 5 && (
                            <button className="link-btn" onClick={() => setExpanded((s) => {
                              const next = new Set(s);
                              if (next.has(n.id)) next.delete(n.id); else next.add(n.id);
                              return next;
                            })}>{isOpen ? "Show fewer" : `Show ${jobs.length - 5} more`}</button>
                          )}
                          {(n.jobCount ?? 0) > jobs.length && (
                            <span className="muted"> · {(n.jobCount ?? 0) - jobs.length} more — open the rule's results to see all</span>
                          )}
                        </li>
                      )}
                    </ul>
                  ) : n.body && <pre>{n.body}</pre>}
                  <div className="row-actions">
                    {!n.read && <button className="btn small" onClick={async () => { await post(`/notifications/${n.id}/read`); changed(); }}>Mark read</button>}
                    {canManage(user) && <button className="btn small danger" onClick={async () => { await del(`/notifications/${n.id}`); changed(); toast("Notification deleted", { tone: "info" }); }}>Delete</button>}
                  </div>
                </div>
              );
            })}
        </div>
      )}
      <OpportunityDrawer id={openId} user={user} onClose={() => setOpenId(null)} />
    </Card>
  );
}

/** 144219 → "2 min 24 s"; 743 → "743 ms". */
function formatMs(ms: number | null): string {
  if (ms == null) return "—";
  if (ms < 1000) return `${ms} ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${(ms / 1000).toFixed(1)} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min ${s % 60} s` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

function SyncLogsPage() {
  const [tab, setTab] = useState<"runs" | "errors">("runs");
  const [pageSize, setPageSize] = usePreference<number>("pagesize.synclogs", 25);
  // Load the most recent 2000 and page in the browser. (Using Rows as the server
  // limit meant there was never a second page, so older runs were unreachable.)
  const { data, error, loading, reload } = useLoad(
    () => api<Array<Record<string, unknown>>>(`${tab === "runs" ? "/sync/runs" : "/errors"}?limit=2000`), [tab],
  );
  type LogRow = Record<string, unknown> & { id?: number };
  const columns: ColumnDef<LogRow>[] = tab === "runs"
    ? [
        { key: "entity", label: "Entity" },
        { key: "progress", label: "Progress", sortable: false, exportValue: (r) => progressOf(r as unknown as SyncStatusRun), render: (r) => {
          const pct = progressOf(r as unknown as SyncStatusRun);
          return <span className="inline-progress">
            <span className="inline-progress-bar"><span style={{ width: `${pct ?? 0}%` }} /></span>
            <span>{pct == null ? "—" : `${pct}%`}</span>
          </span>;
        } },
        { key: "status", label: "Status", render: (r) => <span className={`chip ${String(r.status)}`}>{String(r.status ?? "—")}</span> },
        { key: "pages_fetched", label: "Pages" },
        { key: "records_seen", label: "Records" },
        { key: "duration_ms", label: "Duration", render: (r) => formatMs(r.duration_ms as number | null),
          exportValue: (r) => r.duration_ms as number | null },
        { key: "started_at", label: "Started", render: (r) => dateTime(r.started_at as string | null) },
        { key: "error_message", label: "Error", optional: true },
      ]
    : [
        { key: "occurred_at", label: "When", render: (r) => dateTime(r.occurred_at as string | null) },
        { key: "entity", label: "Entity" },
        { key: "endpoint", label: "Endpoint" },
        { key: "status_code", label: "HTTP" },
        { key: "kind", label: "Kind" },
        { key: "message", label: "Message" },
      ];
  return (
    <Card title="Synchronisation logs" actions={<div className="toolbar">
      <button className={`btn ${tab === "runs" ? "active" : ""}`} onClick={() => setTab("runs")}>Runs</button>
      <button className={`btn ${tab === "errors" ? "active" : ""}`} onClick={() => setTab("errors")}>API errors</button>
      <button className="btn" onClick={reload}>Refresh</button>
    </div>}>
      {error ? <ErrorBox message={error} /> : (
        <DataTable tableId={`synclogs-${tab}`} columns={columns} loading={loading}
          rows={(data ?? []) as LogRow[]} empty={`No ${tab === "runs" ? "sync runs" : "API errors"} recorded.`}
          pageSize={pageSize} onPageSize={setPageSize} />
      )}
    </Card>
  );
}

function SettingsPage({ user, go }: { user: AuthUser; go: (p: PageName) => void }) {
  const { data, error, loading, reload } = useLoad(() => api<Meta>("/meta"), []);
  const [syncing, setSyncing] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const wasRunning = useRef(false);
  useEffect(() => {
    let alive = true;
    const poll = () => api<SyncStatus>("/sync/status")
      .then((status) => {
        if (!alive) return;
        setSyncStatus(status);
        // Refresh meta only once, when a run actually finishes.
        if (wasRunning.current && !status.running) { reload(); toast("Sync finished", { detail: "The latest data from Current RMS is now in use." }); }
        wasRunning.current = status.running;
      })
      .catch(() => undefined);
    void poll();
    const timer = window.setInterval(poll, 2000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [reload]);
  // Both endpoints answer 202 straight away; progress comes from /sync/status.
  async function sync() {
    setSyncing(true); setMsg(null); wasRunning.current = true;
    try {
      await post("/sync");
      setMsg("Sync started — progress is shown below."); toast("Sync started", { tone: "info", detail: "Only changes since the last sync are fetched." });
    } catch (e) { setMsg(`Sync failed to start: ${e instanceof Error ? e.message : String(e)}`); }
    finally { setSyncing(false); }
  }
  async function backfill() {
    setSyncing(true); setMsg(null); wasRunning.current = true;
    try {
      await post("/sync/backfill");
      setMsg("Backfill started. It can take a while; routine syncs wait until it finishes."); toast("History backfill started", { tone: "info" });
    } catch (e) { setMsg(`Backfill failed to start: ${e instanceof Error ? e.message : String(e)}`); }
    finally { setSyncing(false); }
  }
  if (loading && !data) return (
    <div className="stack fade-in">
      <SkeletonCard title="Connection"><SkeletonText lines={7} /></SkeletonCard>
      <SkeletonCard title="Local data"><SkeletonText lines={5} /></SkeletonCard>
    </div>
  );
  if (error) return <ErrorBox message={error} />;
  if (!data) return null;
  return (
    <div className="stack">
      <Card title="Connection">
        <dl className="settings">
          <dt>Status</dt><dd><span className={`chip ${data.connected ? "success" : "error"}`}>{data.connected ? "Connected" : "Not configured"}</span></dd>
          <dt>Subdomain</dt><dd><code>{data.subdomain ?? "—"}</code></dd>
          <dt>Timezone</dt><dd>{data.timeZone ?? "System default"}</dd>
          <dt>Routine sync window</dt><dd>Last {data.lookbackMonths} months · from {date(data.windowStart)}</dd>
          <dt>History in local DB</dt><dd>
            Last {data.historyMonths} months · {data.historyBackfilledAt ? `backfilled ${ago(data.historyBackfilledAt)}` : "not yet backfilled"}
          </dd>
          <dt>Last successful sync</dt><dd>{ago(data.lastSuccessfulSync)}</dd>
          <dt>Your role</dt><dd><span className="chip">{user.role.replace("_", " ")}</span></dd>
        </dl>
        {user.role === "super_admin" && <p className="note">
          Manage approvals, roles and global visibility in <button className="link" onClick={() => go("Admin")}>Admin</button>.
        </p>}
      </Card>
      <Card title="Local data"><dl className="settings">
        {Object.entries(data.counts).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl></Card>
      {user.role === "super_admin" && (
        <Card title="Synchronise now" actions={<div className="toolbar">
          <button className="btn primary" disabled={syncing || data.syncRunning || syncStatus?.running} onClick={sync}>
            {syncing || syncStatus?.running ? <><span className="spinner small" /> Syncing…</> : "Sync recent"}
          </button>
          <button className="btn" disabled={syncing || data.syncRunning || syncStatus?.running} onClick={backfill}>
            Backfill history
          </button>
        </div>}>
          <p className="muted">Pulls opportunities, items, products and groups from Current RMS. Read-only — nothing is written back.</p>
          {syncStatus?.runs.map((run) => {
            const pct = progressOf(run);
            return (
              <div className="sync-progress-row" key={run.entity}>
                <span className="sync-progress-label">
                  <strong>{run.entity}</strong>
                  <span className="muted">
                    {run.status === "running"
                      ? `${run.pages_fetched}${run.total_pages ? ` / ${run.total_pages}` : ""} ${run.entity === "opportunity_items" ? "jobs" : "pages"} · ${run.records_seen}${run.total_records ? ` / ${run.total_records}` : ""} ${run.entity === "opportunity_items" ? "processed" : "records"}`
                      : run.status}
                  </span>
                </span>
                <span className="sync-progress-bar">
                  <span style={{ width: `${pct ?? 0}%` }} className={run.status === "error" ? "error" : ""} />
                </span>
                <strong className="sync-progress-pct">{pct == null ? "—" : `${pct}%`}</strong>
              </div>
            );
          })}
          {msg && <p className="note">{msg}</p>}
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// App shell
// ---------------------------------------------------------------------------
export default function App({ onExternalSignOut, localOnly = false }: { onExternalSignOut?: () => void; localOnly?: boolean } = {}) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [checking, setChecking] = useState(true);
  const [pendingApproval, setPendingApproval] = useState(false);
  const [page, setPage] = useState<PageName>("Dashboard");
  // Job opened from a shared link (#/<page>/job/<id>).
  const [routeJob, setRouteJob] = useState<number | null>(null);
  const [menuOpen, setMenuOpen] = useState(false); // phone menu
  const [aboutOpen, setAboutOpen] = useState(false); // SR_ about dialog
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    localStorage.getItem("currentrms.theme") === "dark" ? "dark" : "light",
  );

  const [moneyOn, setMoneyOn] = useState(() => isMoneyVisible());
  const [, forceZoneRender] = useState(0);
  // The boot splash (main.tsx) waits for this: session checked, app or login on screen.
  useEffect(() => { if (!checking) markAppReady(); }, [checking]);
  const [collapsed, setCollapsed] = usePreference<boolean>("sidebar.collapsed", false);
  const [helpOpen, setHelpOpen] = useState(false);
  const navTip = useNavTooltip();
  const toggleTheme = () => {
    setTheme((t) => { const next = t === "dark" ? "light" : "dark"; announce(`${next} mode enabled`); return next; });
  };
  const toggleValues = () => {
    setMoneyOn((on) => {
      const next = !on; setMoneyVisible(next);
      window.dispatchEvent(new Event("values:changed"));
      toast(next ? "Values are visible" : "Values are hidden", { tone: "info", detail: next ? "Prices and totals now show where you're allowed to see them." : undefined });
      return next;
    });
  };
  // Sales sits right after Dashboard, only for roles with the Sales module.
  const navPages: readonly string[] = [
    "Dashboard", ...(canSeeSales(user) ? ["Sales"] : []), ...BASE_NAV.slice(1),
    ...(user?.role === "super_admin" ? ["Admin"] : []),
  ];
  const navKey = navPages.join("|");
  const navigate = useCallback((p: PageName) => {
    setPage(p); setRouteJob(null); setMenuOpen(false); writeRoute(p, null, true); window.scrollTo({ top: 0 });
  }, []);
  // Address ⇄ page: follow the link on sign-in, and the Back / Forward buttons.
  useEffect(() => {
    if (!user) return;
    const pages = navKey.split("|");
    const apply = () => {
      const r = readRoute(pages);
      const p = (r.page ?? "Dashboard") as PageName;
      setPage(p); setRouteJob(r.job);
      writeRoute(p, r.job, false);
    };
    apply();
    window.addEventListener("popstate", apply);
    return () => window.removeEventListener("popstate", apply);
  }, [user, navKey]);
  useEffect(() => { document.title = user ? `${page} — Current RMS Ops` : "Current RMS — Monitoring & Operations"; }, [page, user]);
  useShortcuts({
    pages: user ? navPages : [],
    go: (p) => { if (user) navigate(p as PageName); },
    toggleSidebar: () => setCollapsed((c) => !c),
    toggleTheme,
    toggleValues: user?.role === "super_admin" ? toggleValues : undefined,
    openHelp: () => { if (user) setHelpOpen(true); },
  });
  // Keep the top-bar Values switch in step when a page turns values on itself.
  useEffect(() => {
    const sync = () => setMoneyOn(isMoneyVisible());
    window.addEventListener("values:changed", sync);
    return () => window.removeEventListener("values:changed", sync);
  }, []);
  useEffect(() => {
    const open = () => setHelpOpen(true);
    window.addEventListener("shortcuts:open", open);
    return () => window.removeEventListener("shortcuts:open", open);
  }, []);
  /** Overlays shared by every screen (toasts). The boot splash lives in main.tsx. */
  const chrome = (node: ReactNode) => (
    <>
      {node}
      <Toaster />
    </>
  );
  useEffect(() => {
    // Don't call the protected endpoint before sign-in (avoids a spurious 401).
    if (!getToken()) return;
    api<Meta>("/meta").then((m) => {
      setDisplayTimeZone(m.timeZone);
      forceZoneRender((n) => n + 1);
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("currentrms.theme", theme);
  }, [theme]);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("reset") === "1") {
      setToken(null);
      setUser(null);
      setPendingApproval(false);
      setChecking(false);
      window.history.replaceState({}, "", window.location.pathname);
      return;
    }
    if (!getToken()) { setChecking(false); return; }
    api<{ user: AuthUser }>("/auth/me")
      .then((r) => { setUser(r.user); setPendingApproval(false); })
      .catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e);
        if (/awaiting administrator approval/i.test(msg)) setPendingApproval(true);
        setToken(null);
      })
      .finally(() => setChecking(false));
  }, []);
  useEffect(() => {
    const expired = () => { setUser(null); setToken(null); };
    window.addEventListener("auth:expired", expired);
    return () => window.removeEventListener("auth:expired", expired);
  }, []);

  // Sidebar badge: refreshed on navigation, every minute, and when the
  // Notifications page marks something read.
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    if (!user) return;
    let alive = true;
    const load = () => api<{ unread: number }>("/notifications/unread-count")
      .then((r) => { if (alive) setUnread(r.unread); }).catch(() => undefined);
    void load();
    const timer = window.setInterval(load, 60_000);
    window.addEventListener("notifications:changed", load);
    return () => { alive = false; window.clearInterval(timer); window.removeEventListener("notifications:changed", load); };
  }, [user, page]);

  if (checking) return chrome(
    <div className="login-page">
      <div className="login-orb orb-one" /><div className="login-orb orb-two" />
      <div className="login-card">
        <div className="login-brand"><div className="brand-mark">CR</div>
          <div><strong>Current RMS</strong><small>Monitoring &amp; Operations</small></div></div>
        <Spinner label="Checking your session…" />
        {onExternalSignOut && <button className="link-btn" onClick={() => { onExternalSignOut(); setChecking(false); }}>Cancel and go back</button>}
      </div>
    </div>
  );
  if (!user && pendingApproval) return chrome(
    <div className="login-page">
      <div className="login-orb orb-one" /><div className="login-orb orb-two" />
      <div className="login-card">
        <div className="login-brand"><div className="brand-mark">CR</div>
          <div><strong>Current RMS</strong><small>Monitoring &amp; Operations</small></div></div>
        <div className="login-intro">
          <span className="login-eyebrow">ACCOUNT PENDING</span>
          <h1>Awaiting approval</h1>
          <p>Your account has been created. Ask the super admin to approve it and assign your role in the Admin page.</p>
        </div>
        <button className="btn primary" style={{ marginTop: 20 }} onClick={async () => {
          setChecking(true); setPendingApproval(false);
          try {
            const me = await api<{ user: AuthUser }>("/auth/me");
            setUser(me.user);
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            if (/awaiting administrator approval/i.test(msg)) setPendingApproval(true);
            setToken(null);
          } finally { setChecking(false); }
        }}>Check again</button>
        <button className="link-btn" onClick={() => {
          if (onExternalSignOut) onExternalSignOut();
          else setToken(null);
          setPendingApproval(false);
          setUser(null);
        }}>Sign out</button>
      </div>
    </div>
  );
  if (!user) return chrome(<Login onSignedIn={setUser} clerkEnabled={!localOnly && Boolean(import.meta.env.VITE_CLERK_PUBLISHABLE_KEY)} />);

  const nav = navPages;
  const go = navigate;

  return chrome(
    <div className={`app ${collapsed ? "sidebar-collapsed" : ""} ${menuOpen ? "menu-open" : ""}`}>
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <button type="button" className="menu-backdrop" aria-label="Close menu" tabIndex={-1} onClick={() => setMenuOpen(false)} />
      <aside className="sidebar" id="app-menu">
        <CloseButton onClick={() => setMenuOpen(false)} label="Close menu" className="menu-close" />
        <div className="brand">
          <div className="brand-mark">CR</div>
          <div className="brand-text"><strong>Current RMS</strong><small>Monitoring &amp; Operations</small></div>
          <button className="sidebar-toggle" onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!collapsed}
            title={`${collapsed ? "Expand" : "Collapse"} sidebar  ( [ )`}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"
              strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
          </button>
        </div>
        <nav aria-label="Main navigation">
          {nav.map((item) => (
            <button key={item} className={`nav-item ${page === item ? "active" : ""}`}
              {...navTip.bind(item, NAV_HELP[item])}
              aria-label={collapsed ? item : undefined} aria-description={NAV_HELP[item]}
              aria-current={page === item ? "page" : undefined}
              onClick={() => go(item as PageName)}>
              <Icon name={item} /><span className="nav-label">{item}</span>
              {item === "Notifications" && unread > 0 && (
                <span className="nav-badge" aria-label={`${unread} unread`}>{unread > 99 ? "99+" : unread}</span>
              )}
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <span className={`dot ${user.status === "approved" ? "green" : "grey"}`} aria-hidden="true" />
          <span>{user.name || user.email}</span>
          <small>{roleLabel(user)}</small>
          <button className="btn small foot-signout" title="Sign out" onClick={async () => {
            if (onExternalSignOut) { onExternalSignOut(); setUser(null); return; }
            await post("/auth/logout"); setToken(null); setUser(null);
          }}>{collapsed ? "⏻" : "Sign out"}</button>
        </div>
        <div className="sidebar-brand">
          <SrCredit onClick={() => setAboutOpen(true)} prefix={collapsed ? "" : "crafted by"} />
        </div>
        <AboutDialog open={aboutOpen} onClose={() => setAboutOpen(false)} />
      </aside>
      <main className="main" id="main-content" tabIndex={-1}>
        <header className="topbar">
          <button type="button" className="menu-button" aria-label="Open menu" aria-controls="app-menu"
            aria-expanded={menuOpen} onClick={() => setMenuOpen(true)}>☰</button>
          <div><h1 key={page}>{page}</h1><p>Live view of your locally synced Current RMS data</p></div>
          <div className="topbar-right">
            <button className="btn theme-toggle kbd-hint" onClick={() => setHelpOpen(true)} title="Keyboard shortcuts">
              <kbd>?</kbd> Shortcuts
            </button>
            <button className="btn theme-toggle" aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
              title="Toggle light / dark mode  ( t )" onClick={toggleTheme}>
              {theme === "dark" ? "☀ Light" : "☾ Dark"}
            </button>
            {user.role === "super_admin" && (
              <button className="btn theme-toggle" aria-pressed={moneyOn}
                title="Show or hide monetary values  ( v )" onClick={toggleValues}>
                {moneyOn ? "◉ Values" : "◌ Values"}
              </button>
            )}
            <span className="muted">{user.email}</span>
          </div>
        </header>
        <ShortcutsHelp open={helpOpen} onClose={() => setHelpOpen(false)} pages={nav} />
        {navTip.node}
        <BackToTop />
        <div className="content page-enter" key={page}>
          <Suspense fallback={<div className="loading-panel"><Spinner label="Loading page…" /></div>}>
          {page === "Dashboard" && <DashboardPage go={go} user={user} />}
          {page === "Opportunities" && <OpportunitiesPage user={user} />}
          {page === "Work Orders" && <WorkOrdersPage user={user} />}
          {page === "Upcoming Jobs" && <UpcomingPage user={user} />}
          {page === "Product Monitoring" && <ProductsPage user={user} />}
          {page === "Product Groups" && <ProductGroupsPage />}
          {page === "Monitoring Rules" && <RulesPage user={user} />}
          {page === "Notifications" && <NotificationsPage user={user} />}
          {page === "Synchronization Logs" && <SyncLogsPage />}
          {page === "Settings" && <SettingsPage user={user} go={go} />}
          {page === "Admin" && <AdminPage user={user} />}
          {page === "Sales" && (canSeeSales(user) ? <SalesPage user={user} /> : <div className="card"><div className="card-body"><p className="empty">Your role does not include the Sales module.</p></div></div>)}
          </Suspense>
        </div>
        <OpportunityDrawer id={routeJob} user={user}
          onClose={() => { setRouteJob(null); writeRoute(page, null, false); }} />
      </main>
    </div>
  );
}


