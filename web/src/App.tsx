import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  BarChart, Bar, PieChart, Pie, Cell, XAxis, YAxis, Tooltip, ResponsiveContainer, Legend,
} from "recharts";
import { api, post, del, getToken, setToken, type AuthUser } from "./api";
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
import type { Opportunity, Page, Notification, Meta, ColumnDef, SyncStatus, SyncStatusRun } from "./types";
import { progressOf } from "./types";
import { date, dateTime, money, ago, isMoneyVisible, setMoneyVisible, setDisplayTimeZone } from "./types";
import {
  SkeletonText, SkeletonMetrics, SkeletonChart, SkeletonDonut,
  SkeletonTable, SkeletonCard, SkeletonList, SkeletonControls, Spinner,
} from "./Skeleton";

const BASE_NAV = [
  "Dashboard", "Opportunities", "Work Orders", "Upcoming Jobs", "Product Monitoring",
  "Product Groups", "Monitoring Rules", "Notifications", "Synchronization Logs", "Settings",
] as const;
type PageName = (typeof BASE_NAV)[number] | "Admin";


type SortDir = "asc" | "desc" | null;
interface SortState { key: string | null; dir: SortDir }
const SORT_FIELDS = new Set([
  "id", "number", "subject", "state", "status", "starts_at", "ends_at",
  "charge_total", "member_name", "project_name", "crm_updated_at", "duration_minutes",
]);
const COLUMN_SORT: Record<string, string> = {
  state_name: "state", status_name: "status", setup_starts_at: "starts_at",
  delivery_country: "starts_at", venue: "starts_at", owner_name: "owned_by",
  reference: "number", chargeable_days: "chargeable_days", currency: "number",
  group_name: "name", times_used: "starts_at", recent_jobs: "starts_at",
  last_used_at: "starts_at", barcode: "barcode", description: "description",
  stock_method_name: "stock_method", stock_type_name: "allowed_stock_type",
  active: "active", ends_at: "ends_at", starts_at: "starts_at",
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

const COLORS = ["#2563eb", "#16a34a", "#f59e0b", "#dc2626", "#7c3aed", "#0891b2", "#db2777"];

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
function StatusDot({ status }: { status: number | null }) {
  const cls = status === 50 || status === 60 || status === 70 ? "red"
    : status === 1 || status === 5 ? "amber"
    : status === 20 || status === 40 ? "green" : "grey";
  return <span className={`dot ${cls}`} title={`Status ${status ?? "?"}`} />;
}
/** Columns shared by Opportunities / Work Orders / Upcoming Jobs. */
function opportunityColumns(user?: AuthUser): ColumnDef<Opportunity>[] {
  const isAdmin = user?.role === "super_admin" || user?.role === "admin";
  return [
    { key: "number", label: "Opportunity number", render: (r) =>
      r.number ? <code>{r.number}</code> : (isAdmin ? <code>#{r.id}</code> : "—") },
    { key: "subject", label: "Subject" },
    { key: "member_name", label: "Customer" },
    { key: "state_name", label: "Stage", render: (r) => <span className="chip">{r.state_name ?? "Unknown"}</span> },
    { key: "status_name", label: "Work Order status", optional: true, render: (r) => <span className="status-cell"><StatusDot status={r.status} />{r.status_name ?? "—"}</span> },
    { key: "starts_at", label: "Starts", render: (r) => dateTime(r.starts_at) },
    { key: "ends_at", label: "Ends", render: (r) => dateTime(r.ends_at) },
    ...(isAdmin ? [{ key: "charge_total", label: "Value", render: (r: Opportunity) => money(r.charge_total, r.currency ?? "AED") } as ColumnDef<Opportunity>] : []),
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
  return { data, error, loading, reload: () => setNonce((n) => n + 1) };
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------
function DashboardPage({ go, user }: { go: (p: PageName) => void; user?: AuthUser }) {
  const [pageSize, setPageSize] = usePreference<number>("dashboard.pageSize", 25);
  const [sort, setSort] = useState<SortState>({ key: "starts_at", dir: "asc" });
  const [scope, setScope] = useState("this_year");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const qs = new URLSearchParams({ scope, pageSize: String(apiPageSize(pageSize)) });
  appendSort(qs, sort);
  if (scope === "custom" && from && to) { qs.set("from", from); qs.set("to", to); }
  const { data, error, loading, reload } = useLoad(
    () => api<DashboardData>(`/dashboard?${qs}`), [scope, from, to, sort.key, sort.dir],
  );
  if (loading) return (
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
  const metrics = [
    { label: "Total opportunities", value: k.totalOpportunities, tone: "blue" },
    { label: "Active", value: k.activeOpportunities, tone: "green" },
    { label: "Work Orders", value: k.workOrders, tone: "purple" },
    { label: "Upcoming jobs", value: k.upcomingCount, tone: "amber" },
    ...(isAdmin ? [{ label: "Active value", value: money(k.totalActiveValue), tone: "teal" }] : []),
  ];
  const upcomingColumns: ColumnDef<Opportunity>[] = [
    { key: "number", label: "Opportunity number", render: (r) => r.number ? <code>{r.number}</code> : (isAdmin ? <code>#{r.id}</code> : "—") },
    { key: "subject", label: "Subject" },
    { key: "member_name", label: "Customer" },
    { key: "starts_at", label: "Starts", render: (r) => date(r.starts_at) },
    { key: "status_name", label: "Status" },
    { key: "status", label: "", render: (r) => <StatusDot status={r.status} /> },
  ];
  return (
    <div className="stack">
      <div className="card">
        <div className="card-body timeframe-bar">
          <span className="timeframe-label">Viewing</span>
          <select value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="all">All time</option>
            <option value="this_year">This year (default)</option>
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
            {data.range.from ?? "∞"} → {data.range.to ?? "∞"}
          </span>
          <button className="btn small" onClick={reload}>Refresh</button>
        </div>
      </div>

      {k.totalOpportunities === 0 && (
        <div className="banner">
          <strong>No data in this timeframe.</strong> Try a wider range or ask the super admin to run a sync.
          {isAdmin && <button className="btn primary small" onClick={async () => { await post("/sync"); reload(); }}>Sync now</button>}
        </div>
      )}
      <div className="metrics">
        {metrics.map((m) => <div className={`metric ${m.tone}`} key={m.label}>
          <span className="metric-label">{m.label}</span><span className="metric-value">{m.value}</span>
        </div>)}
      </div>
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
            <div className="country-chart">
              <ResponsiveContainer width="100%" height={240}>
                <PieChart>
                  <Pie data={data.charts.byCountry} dataKey="count" nameKey="name"
                    innerRadius={55} outerRadius={90} label>
                    {data.charts.byCountry.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                  </Pie>
                  <Tooltip formatter={(v) => [`${v} jobs`, "Jobs"]} />
                  <Legend />
                </PieChart>
              </ResponsiveContainer>
              <ul className="country-list">
                {data.charts.byCountry.slice(0, 6).map((c, i) => (
                  <li key={c.name}>
                    <span className="dot" style={{ background: COLORS[i % COLORS.length] }} />
                    <span>{c.name}</span>
                    <strong>{c.count} jobs</strong>
                  </li>
                ))}
              </ul>
            </div>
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
          onSort={(key, dir) => setSort({ key, dir })} />
      </Card>
    </div>
  );
}

interface DashboardData {
  range: { scope: string; from: string | null; to: string | null };
  kpis: {
    totalOpportunities: number; activeOpportunities: number; workOrders: number;
    upcomingCount: number; totalActiveValue: number; averageDurationMinutes: number | null;
    durationUnavailable: number; lastSuccessfulSync: string | null;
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
  statuses: Array<{ value: number; label: string }>;
  countries: Array<{ code: string | null; name: string | null; count: number }>;
  owners: Array<{ id: number; name: string; count: number }>;
}

function OpportunityTable({ endpoint, title, sub, user, fixedState }: {
  endpoint: string; title: string; sub?: string; user?: AuthUser; fixedState?: number;
}) {
  const [pageSize, setPageSize] = usePreference<number>(`pagesize.${endpoint}`, 25);
  const [sort, setSort] = useState<SortState>({ key: "starts_at", dir: "asc" });
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [state, setState] = useState("");
  const [country, setCountry] = useState("");
  const [owner, setOwner] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const { data: options } = useLoad(() => api<FilterOptions>("/filters"), []);

  const debouncedSearch = useDebounced(q, 250);
  useEffect(() => { setSearch(debouncedSearch); setPage(1); }, [debouncedSearch]);

  const qs = new URLSearchParams({ page: String(page), pageSize: String(apiPageSize(pageSize)) });
  appendSort(qs, sort);
  if (search) qs.set("q", search);
  const chosenState = fixedState ?? (state ? Number(state) : null);
  if (chosenState != null) qs.set("state", String(chosenState));
  if (country) qs.set("country", country);
  if (owner) qs.set("owner", owner);
  if (from) qs.set("from", from);
  if (to) qs.set("to", to);

  const { data, error, loading, reload } = useLoad(
    () => api<Page<Opportunity>>(`${endpoint}?${qs}`),
    [endpoint, page, pageSize, search, chosenState, country, owner, from, to, sort.key, sort.dir],
  );

  function clear() {
    setQ(""); setSearch(""); setState(""); setCountry(""); setOwner(""); setFrom(""); setTo(""); setPage(1);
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
          onSort={(key, dir) => { setSort({ key, dir }); setPage(1); }} />
      )}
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
  const qs = new URLSearchParams({ scope, page: String(page), pageSize: String(apiPageSize(pageSize)) });
  appendSort(qs, sort);
  if (includeQuotations) qs.set("includeQuotations", "true");
  const { data, error, loading } = useLoad(
    () => api<Page<Opportunity> & { range: { from: string | null; to: string | null } }>(`/upcoming?${qs}`),
    [scope, page, pageSize, includeQuotations, sort.key, sort.dir],
  );
  return (
    <Card title="Upcoming jobs" sub={data ? `Window: ${data.range.from ?? "∞"} → ${data.range.to ?? "∞"}` : undefined}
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
          onSort={(key, dir) => { setSort({ key, dir }); setPage(1); }} />
      )}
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
  const { data, error, loading, reload } = useLoad(
    () => api<Page<Record<string, unknown>>>(`/products?${qs}`),
    [page, pageSize, search, group, stockMethod, stockType, usage, includeInactive],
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
    { key: "image", label: "Image", render: (r) => r.id && r.has_icon ? (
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
    { key: "status_name", label: "Status", optional: true },
    { key: "ends_at", label: "Ends", optional: true, render: (j) => dateTime(j.ends_at) },
    { key: "owner_name", label: "Owner", optional: true },
    { key: "project_name", label: "Project", optional: true },
    { key: "member_name", label: "Customer", optional: true },
  ];
  return (
    <Card title="Product monitoring"
      sub="Know what equipment you own, how it is stocked, and which jobs use it — click a product to see those jobs"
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
          onSort={(key, dir) => { setSort({ key, dir }); setPage(1); }} />
      )}
      <Drawer
        open={openProduct != null}
        onClose={() => { setOpenProduct(null); setProductJobs(null); }}
        title="Jobs using this product"
        subtitle="Where this item is planned — combine with the product-group view in Monitoring Rules."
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
              pageSize={jobsPageSize} onPageSize={setJobsPageSize} />
          </>
        )}
      </Drawer>
      {lightbox && <Lightbox
        src={`/api/products/${lightbox.id}/image`}
        title={lightbox.name}
        onClose={() => setLightbox(null)}
      />}
    </Card>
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
    <Card title="Product groups" sub="Groups are derived from your products and line items">
      {error ? <ErrorBox message={error} /> : (
        <DataTable tableId="productgroups" columns={columns} rows={(data ?? []) as Group[]}
          loading={loading} empty="No product groups synced yet." pageSize={pageSize} onPageSize={setPageSize} />
      )}
    </Card>
  );
}

function NotificationsPage() {
  const { data, error, loading, reload } = useLoad(() => api<Notification[]>("/notifications?limit=200"), []);
  return (
    <Card title="Notifications" actions={<button className="btn" onClick={async () => { await post("/notifications/read-all"); reload(); }}>Mark all read</button>}>
      {loading ? <SkeletonList rows={4} /> : error ? <ErrorBox message={error} /> : (
        <div className="notifications">
          {(data ?? []).length === 0 ? <Empty text="No notifications yet." hint="They appear when a rule's match set changes or a sync fails." /> :
            (data ?? []).map((n) => (
              <div className={`notification ${n.read ? "read" : ""}`} key={n.id}>
                <div className="notification-head">
                  <span className={`tag ${n.type}`}>{n.type.replace(/_/g, " ")}</span>
                  <strong>{n.title}</strong><time>{ago(n.created_at)}</time>
                </div>
                {n.body && <pre>{n.body}</pre>}
                <div className="row-actions">
                  {!n.read && <button className="btn small" onClick={async () => { await post(`/notifications/${n.id}/read`); reload(); }}>Mark read</button>}
                  <button className="btn small danger" onClick={async () => { await del(`/notifications/${n.id}`); reload(); }}>Delete</button>
                </div>
              </div>
            ))}
        </div>
      )}
    </Card>
  );
}

function SyncLogsPage() {
  const [tab, setTab] = useState<"runs" | "errors">("runs");
  const [pageSize, setPageSize] = usePreference<number>("pagesize.synclogs", 25);
  const { data, error, loading, reload } = useLoad(
    () => api<Array<Record<string, unknown>>>(`${tab === "runs" ? "/sync/runs" : "/errors"}?limit=${apiPageSize(pageSize)}`), [tab, pageSize],
  );
  type LogRow = Record<string, unknown> & { id?: number };
  const columns: ColumnDef<LogRow>[] = tab === "runs"
    ? [
        { key: "entity", label: "Entity" },
        { key: "progress", label: "Progress", render: (r) => {
          const pct = progressOf(r as unknown as SyncStatusRun);
          return <span className="inline-progress">
            <span className="inline-progress-bar"><span style={{ width: `${pct ?? 0}%` }} /></span>
            <span>{pct == null ? "—" : `${pct}%`}</span>
          </span>;
        } },
        { key: "status", label: "Status", render: (r) => <span className={`chip ${String(r.status)}`}>{String(r.status ?? "—")}</span> },
        { key: "pages_fetched", label: "Pages" },
        { key: "records_seen", label: "Records" },
        { key: "duration_ms", label: "Duration", render: (r) => r.duration_ms == null ? "—" : `${r.duration_ms}ms` },
        { key: "started_at", label: "Started", render: (r) => dateTime(r.started_at as string | null) },
        { key: "error_message", label: "Error", optional: true },
      ]
    : [
        { key: "occurred_at", label: "When", render: (r) => date(r.occurred_at as string | null) },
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
        if (wasRunning.current && !status.running) reload();
        wasRunning.current = status.running;
      })
      .catch(() => undefined);
    void poll();
    const timer = window.setInterval(poll, 2000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [reload]);
  async function sync() {
    setSyncing(true); setMsg(null); wasRunning.current = true;
    try {
      const r = await post<{ status: string; entities: Array<{ entity: string; status: string; records: number }> }>("/sync");
      setMsg(`${r.status}: ${r.entities.map((e) => `${e.entity}=${e.records}`).join(", ")}`); reload();
    } catch (e) { setMsg(`Sync failed: ${e instanceof Error ? e.message : String(e)}`); }
    finally { setSyncing(false); }
  }
  async function backfill() {
    setSyncing(true); setMsg(null); wasRunning.current = true;
    try {
      const r = await post<{ status: string; entities: Array<{ entity: string; status: string; records: number }> }>("/sync/backfill");
      setMsg(`Backfill ${r.status}: ${r.entities.map((e) => `${e.entity}=${e.records}`).join(", ")}`); reload();
    } catch (e) { setMsg(`Backfill failed: ${e instanceof Error ? e.message : String(e)}`); }
    finally { setSyncing(false); }
  }
  if (loading) return (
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
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    localStorage.getItem("currentrms.theme") === "dark" ? "dark" : "light",
  );

  const [moneyOn, setMoneyOn] = useState(() => isMoneyVisible());
  const [, forceZoneRender] = useState(0);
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

  if (checking) return (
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
  if (!user && pendingApproval) return (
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
  if (!user) return <Login onSignedIn={setUser} clerkEnabled={!localOnly && Boolean(import.meta.env.VITE_CLERK_PUBLISHABLE_KEY)} />;

  const nav: readonly string[] = user.role === "super_admin" ? [...BASE_NAV, "Admin"] : BASE_NAV;

  return (
    <div className="app">
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <aside className="sidebar">
        <div className="brand"><div className="brand-mark">CR</div><div><strong>Current RMS</strong><small>Monitoring &amp; Operations</small></div></div>
        <nav aria-label="Main navigation">
          {nav.map((item) => (
            <button key={item} className={`nav-item ${page === item ? "active" : ""}`}
              onClick={() => setPage(item as PageName)}>
              <Icon name={item} /><span>{item}</span>
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <span className={`dot ${user.status === "approved" ? "green" : "grey"}`} aria-hidden="true" />
          <span>{user.name || user.email}</span>
          <small>{user.role.replace("_", " ")} · read-only</small>
          <button className="btn small" onClick={async () => {
            if (onExternalSignOut) { onExternalSignOut(); setUser(null); return; }
            await post("/auth/logout"); setToken(null); setUser(null);
          }}>Sign out</button>
        </div>
      </aside>
      <main className="main" id="main-content">
        <header className="topbar">
          <div><h1>{page}</h1><p>Live view of your locally synced Current RMS data</p></div>
          <div className="topbar-right">
            <button className="btn theme-toggle" aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
              title="Toggle light / dark mode"
              onClick={() => { const next = theme === "dark" ? "light" : "dark"; setTheme(next); announce(`${next} mode enabled`); }}>
              {theme === "dark" ? "☀ Light" : "☾ Dark"}
            </button>
            {user.role === "super_admin" && (
              <button className="btn theme-toggle" aria-pressed={moneyOn}
                title="Show or hide monetary values"
                onClick={() => { const next = !moneyOn; setMoneyOn(next); setMoneyVisible(next); announce(next ? "Values visible" : "Values hidden"); }}>
                {moneyOn ? "◉ Values" : "◌ Values"}
              </button>
            )}
            <span className="muted">{user.email}</span>
          </div>
        </header>
        <div className="content fade-in" key={page}>
          <Suspense fallback={<div className="loading-panel"><Spinner label="Loading page…" /></div>}>
          {page === "Dashboard" && <DashboardPage go={setPage} user={user} />}
          {page === "Opportunities" && <OpportunitiesPage user={user} />}
          {page === "Work Orders" && <WorkOrdersPage user={user} />}
          {page === "Upcoming Jobs" && <UpcomingPage user={user} />}
          {page === "Product Monitoring" && <ProductsPage user={user} />}
          {page === "Product Groups" && <ProductGroupsPage />}
          {page === "Monitoring Rules" && <RulesPage user={user} />}
          {page === "Notifications" && <NotificationsPage />}
          {page === "Synchronization Logs" && <SyncLogsPage />}
          {page === "Settings" && <SettingsPage user={user} go={setPage} />}
          {page === "Admin" && <AdminPage user={user} />}
          </Suspense>
        </div>
      </main>
    </div>
  );
}


