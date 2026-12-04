import { useEffect, useMemo, useState } from "react";
import {
  ResponsiveContainer, ComposedChart, Bar, Line, XAxis, YAxis, Tooltip, Legend, CartesianGrid,
  BarChart, AreaChart, Area, PieChart, Pie, Cell,
} from "recharts";
import { api, type AuthUser } from "./api";
import { useLoad, usePreference } from "./hooks";
import { dateTime, money, isMoneyVisible, setMoneyVisible, type ColumnDef, type Opportunity, type Page } from "./types";
import { DataTable, apiPageSize } from "./DataTable";
import DateRange from "./DateRange";
import OpportunityDrawer from "./OpportunityDetail";
import { SkeletonCard, SkeletonChart, SkeletonMetrics } from "./Skeleton";

// ---------------------------------------------------------------------------
// Shape of GET /api/sales/summary
// ---------------------------------------------------------------------------
interface Agg { orders: number; quotations: number; orderCount: number; quotationCount: number }
export interface SalesSummary {
  range: { scope: string; from: string | null; to: string | null };
  basis: "start" | "created";
  currency: string | null;
  currencies: Array<{ currency: string; orders: number; quotations: number; jobs: number }>;
  kpis: {
    ordersValue: number; quotationsValue: number; orderCount: number; quotationCount: number;
    averageOrder: number | null; ordersShare: number | null;
    largestOrder: { id: number; number: string | null; subject: string | null; customer: string | null; value: number } | null;
  };
  byMonth: Array<Agg & { month: string }>;
  byOwner: Array<Agg & { id: number | null; name: string }>;
  byCustomer: Array<Agg & { id: number | null; name: string }>;
  customerCount: number;
  byCountry: Array<Agg & { code: string | null; name: string }>;
  byGroup: Array<Agg & { id: number; name: string }>;
  orderBands: Array<{ label: string; count: number; value: number }>;
  itemsCoverage: { known: number; total: number };
}

const PERIODS = [
  { value: "this_year", label: "This year" }, { value: "last_12_months", label: "Last 12 months" },
  { value: "this_quarter", label: "This quarter" }, { value: "this_month", label: "This month" },
  { value: "last_month", label: "Last month" }, { value: "last_year", label: "Last year" },
  { value: "all", label: "All time" }, { value: "custom", label: "Custom range…" },
];
const ORDER = "#7c3aed";
const QUOTE = "#0891b2";
const COUNT = "#f59e0b";
const PIE = ["#7c3aed", "#0891b2", "#16a34a", "#f59e0b", "#dc2626", "#2563eb", "#db2777", "#64748b"];

const compact = (v: number) => new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(v);
const pct = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)}%`);
const monthLabel = (m: string) => new Intl.DateTimeFormat("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" }).format(new Date(`${m}-01T00:00:00Z`));
const curLabel = (c: string | null) => (c == null ? "" : c === "Unknown" ? "No currency" : c);
const full = (v: number, c: string | null) => money(v, !c || c === "Unknown" ? "XXX" : c);

/** Values are switched off: show this instead of figures (the toggle is a screen-privacy choice). */
function ValuesHidden() {
  return (
    <div className="card sales-hidden">
      <div className="card-body">
        <strong>Values are hidden</strong>
        <p className="muted">Sales reports are made of values. Show them to use this page (press <kbd>v</kbd> or use the switch at the top).</p>
        <button className="btn primary" onClick={() => { setMoneyVisible(true); window.dispatchEvent(new Event("values:changed")); }}>Show values</button>
      </div>
    </div>
  );
}

function useValuesVisible(): boolean {
  const [on, setOn] = useState(isMoneyVisible);
  useEffect(() => {
    const sync = () => setOn(isMoneyVisible());
    window.addEventListener("values:changed", sync);
    return () => window.removeEventListener("values:changed", sync);
  }, []);
  return on;
}

// ---------------------------------------------------------------------------
// Dashboard snapshot
// ---------------------------------------------------------------------------
export function SalesSnapshot({ onOpen }: { onOpen: () => void }) {
  const visible = useValuesVisible();
  const { data, error, loading } = useLoad(() => api<SalesSummary>("/sales/summary?scope=this_year"), []);
  if (!visible) return null;
  const k = data?.kpis;
  const c = data?.currency ?? null;
  return (
    <section className="card sales-snapshot">
      <div className="card-head">
        <div><h2>Sales this year</h2><span className="muted">{c ? `In ${curLabel(c)} · by job date · currencies are never combined` : "Orders and quotations"}</span></div>
        <button className="btn small" onClick={onOpen}>Open Sales →</button>
      </div>
      <div className="card-body">
        {error ? <p className="error-box">{error}</p> : loading || !data || !k ? <SkeletonChart /> : (
          <div className="snapshot-grid">
            <div className="snapshot-kpis">
              <div><span>Orders</span><strong title={full(k.ordersValue, c)}>{curLabel(c)} {compact(k.ordersValue)}</strong><small>{k.orderCount.toLocaleString()} jobs</small></div>
              <div><span>Quotations</span><strong title={full(k.quotationsValue, c)}>{curLabel(c)} {compact(k.quotationsValue)}</strong><small>{k.quotationCount.toLocaleString()} jobs</small></div>
              <div><span>Average order</span><strong>{k.averageOrder == null ? "—" : `${curLabel(c)} ${compact(k.averageOrder)}`}</strong><small>{pct(k.ordersShare)} of jobs are orders</small></div>
            </div>
            <div className="snapshot-chart">
              <ResponsiveContainer width="100%" height={170}>
                <AreaChart data={data.byMonth.map((m) => ({ ...m, label: monthLabel(m.month) }))} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="snapOrders" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={ORDER} stopOpacity={0.45} /><stop offset="100%" stopColor={ORDER} stopOpacity={0.02} /></linearGradient>
                    <linearGradient id="snapQuotes" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={QUOTE} stopOpacity={0.3} /><stop offset="100%" stopColor={QUOTE} stopOpacity={0.02} /></linearGradient>
                  </defs>
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                  <YAxis tickFormatter={compact} tick={{ fontSize: 11 }} width={44} tickLine={false} axisLine={false} />
                  <Tooltip formatter={(v: number, n: string) => [full(v, c), n]} />
                  <Area type="monotone" dataKey="quotations" name="Quotations" stroke={QUOTE} fill="url(#snapQuotes)" strokeWidth={1.5} />
                  <Area type="monotone" dataKey="orders" name="Orders" stroke={ORDER} fill="url(#snapOrders)" strokeWidth={2} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <ol className="rank-list snapshot-top">
              <li className="rank-more"><strong>Top salespeople (orders)</strong></li>
              {data.byOwner.slice(0, 5).map((o) => {
                const max = data.byOwner[0]?.orders || 1;
                return (
                  <li key={o.name}>
                    <span className="rank-name">{o.name}</span>
                    <span className="rank-bar"><span style={{ width: `${Math.max(2, (o.orders / max) * 100)}%`, background: ORDER }} /></span>
                    <span className="rank-count" title={full(o.orders, c)}>{compact(o.orders)}</span>
                    <span className="rank-pct">{o.orderCount}</span>
                  </li>
                );
              })}
            </ol>
          </div>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Sales page
// ---------------------------------------------------------------------------
interface FilterOptions {
  countries: Array<{ code: string | null; name: string | null; count: number }>;
  owners: Array<{ id: number; name: string; count: number }>;
}

export default function SalesPage({ user }: { user: AuthUser }) {
  const visible = useValuesVisible();
  const [scope, setScope] = usePreference<string>("sales.scope", "this_year");
  const [basis, setBasis] = usePreference<"start" | "created">("sales.basis", "start");
  const [currency, setCurrency] = useState("");
  const [stage, setStage] = useState("");
  const [owner, setOwner] = useState("");
  const [country, setCountry] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);
  const { data: options } = useLoad(() => api<FilterOptions>("/filters"), []);

  const qs = new URLSearchParams({ scope, basis });
  if (scope === "custom") { if (from) qs.set("from", from); if (to) qs.set("to", to); }
  if (currency) qs.set("currency", currency);
  if (stage) qs.set("stage", stage);
  if (owner) qs.set("owner", owner);
  if (country) qs.set("country", country);
  const url = `/sales/summary?${qs}`;
  const { data, error, loading } = useLoad(() => api<SalesSummary>(url), [url]);
  const c = data?.currency ?? null;

  if (!visible) return <ValuesHidden />;

  return (
    <div className="stack sales-page">
      <div className="card">
        <div className="card-body sales-filters">
          <label>Period<select value={scope} onChange={(e) => setScope(e.target.value)}>
            {PERIODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select></label>
          {scope === "custom" && <DateRange value={{ from, to }} compact onChange={(r) => { setFrom(r.from); setTo(r.to); }} />}
          <div className="seg" role="radiogroup" aria-label="Date basis">
            <button role="radio" aria-checked={basis === "start"} className={basis === "start" ? "active" : ""} onClick={() => setBasis("start")}
              title="Report jobs by when they take place">Job date</button>
            <button role="radio" aria-checked={basis === "created"} className={basis === "created" ? "active" : ""} onClick={() => setBasis("created")}
              title="Report jobs by when they were created in Current RMS (when the sale was made)">Created date</button>
          </div>
          <label>Currency<select value={currency || c || ""} onChange={(e) => setCurrency(e.target.value)}>
            {(data?.currencies ?? []).map((x) => (
              <option key={x.currency} value={x.currency}>{curLabel(x.currency)} · {compact(x.orders)} orders</option>
            ))}
          </select></label>
          <label>Stage<select value={stage} onChange={(e) => setStage(e.target.value)}>
            <option value="">Orders and quotations</option><option value="orders">Orders only</option><option value="quotations">Quotations only</option>
          </select></label>
          <label>Salesperson<select value={owner} onChange={(e) => setOwner(e.target.value)}>
            <option value="">Everyone</option>
            {(options?.owners ?? []).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select></label>
          <label>Country<select value={country} onChange={(e) => setCountry(e.target.value)}>
            <option value="">All countries</option>
            {(options?.countries ?? []).map((x) => <option key={x.code ?? x.name} value={x.code ?? ""}>{x.name}</option>)}
          </select></label>
          {(stage || owner || country || currency) && (
            <button className="btn small" onClick={() => { setStage(""); setOwner(""); setCountry(""); setCurrency(""); }}>Clear filters</button>
          )}
        </div>
      </div>

      {error ? <p className="error-box">{error}</p> : !data ? (
        <><SkeletonMetrics /><SkeletonCard title="Sales by month"><SkeletonChart /></SkeletonCard></>
      ) : (
        <SalesReport data={data} c={c} loading={loading} onOpen={setOpenId} />
      )}

      {data && c && (
        <SalesJobs currency={c} scope={scope} basis={basis} from={data.range.from} to={data.range.to}
          stage={stage} owner={owner} country={country} onOpen={setOpenId} />
      )}
      <OpportunityDrawer id={openId} user={user} onClose={() => setOpenId(null)} />
    </div>
  );
}

function SalesReport({ data, c, loading, onOpen }: { data: SalesSummary; c: string | null; loading: boolean; onOpen: (id: number) => void }) {
  const k = data.kpis;
  const months = useMemo(() => data.byMonth.map((m) => ({ ...m, label: monthLabel(m.month) })), [data.byMonth]);
  const owners = data.byOwner.slice(0, 10);
  const countries = data.byCountry.slice(0, 7);
  const countryRest = data.byCountry.slice(7).reduce((s, x) => s + x.orders + x.quotations, 0);
  const countryPie = [...countries.map((x) => ({ name: x.name, value: x.orders + x.quotations })), ...(countryRest ? [{ name: "Others", value: countryRest }] : [])];
  const v = (n: number) => `${curLabel(c)} ${compact(n)}`;
  const tip = (val: number, name: string) => [full(val, c), name];
  return (
    <div className={`stack ${loading ? "is-refreshing" : ""}`}>
      <div className="metrics sales-kpis">
        <div className="metric purple" title={full(k.ordersValue, c)}><span className="metric-label">Orders value</span><span className="metric-value">{v(k.ordersValue)}</span></div>
        <div className="metric teal" title={full(k.quotationsValue, c)}><span className="metric-label">Quotations value</span><span className="metric-value">{v(k.quotationsValue)}</span></div>
        <div className="metric blue"><span className="metric-label">Orders</span><span className="metric-value">{k.orderCount.toLocaleString()}</span></div>
        <div className="metric amber"><span className="metric-label">Average order</span><span className="metric-value">{k.averageOrder == null ? "—" : v(k.averageOrder)}</span></div>
        <div className="metric green" title="Share of jobs in this view that are orders (not a true conversion rate: quotation outcomes aren't tracked)">
          <span className="metric-label">Orders share of jobs</span><span className="metric-value">{pct(k.ordersShare)}</span></div>
        <button className="metric red largest" disabled={!k.largestOrder} onClick={() => k.largestOrder && onOpen(k.largestOrder.id)}
          title={k.largestOrder ? `${k.largestOrder.number ?? ""} — ${k.largestOrder.subject ?? ""}` : undefined}>
          <span className="metric-label">Largest order</span>
          <span className="metric-value">{k.largestOrder ? v(k.largestOrder.value) : "—"}</span>
          {k.largestOrder && <small className="largest-sub">{k.largestOrder.customer ?? k.largestOrder.number}</small>}
        </button>
      </div>

      <section className="card">
        <div className="card-head"><div><h2>Sales by month</h2>
          <span className="muted">{curLabel(c)} · by {data.basis === "created" ? "created date" : "job date"} · bars = value, line = number of orders</span></div></div>
        <div className="card-body">
          <ResponsiveContainer width="100%" height={300}>
            <ComposedChart data={months} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--line)" />
              <XAxis dataKey="label" tick={{ fontSize: 11 }} />
              <YAxis yAxisId="v" tickFormatter={compact} tick={{ fontSize: 11 }} width={52} />
              <YAxis yAxisId="n" orientation="right" allowDecimals={false} tick={{ fontSize: 11 }} width={36} />
              <Tooltip formatter={(val: number, name: string) => (name === "Orders (count)" ? [val, name] : tip(val, name))} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar yAxisId="v" dataKey="orders" name="Orders" fill={ORDER} radius={[4, 4, 0, 0]} animationDuration={700} />
              <Bar yAxisId="v" dataKey="quotations" name="Quotations" fill={QUOTE} radius={[4, 4, 0, 0]} animationDuration={700} />
              <Line yAxisId="n" type="monotone" dataKey="orderCount" name="Orders (count)" stroke={COUNT} strokeWidth={2} dot={{ r: 2 }} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </section>

      <div className="grid-2">
        <section className="card">
          <div className="card-head"><div><h2>Salespeople</h2><span className="muted">Top 10 by order value</span></div></div>
          <div className="card-body">
            <ResponsiveContainer width="100%" height={Math.max(160, owners.length * 30)}>
              <BarChart data={owners} layout="vertical" margin={{ top: 0, right: 12, left: 0, bottom: 0 }}>
                <XAxis type="number" tickFormatter={compact} tick={{ fontSize: 11 }} />
                <YAxis type="category" dataKey="name" width={130} tick={{ fontSize: 11 }} />
                <Tooltip formatter={tip} />
                <Bar dataKey="orders" name="Orders" stackId="s" fill={ORDER} animationDuration={700} />
                <Bar dataKey="quotations" name="Quotations" stackId="s" fill={QUOTE} radius={[0, 4, 4, 0]} animationDuration={700} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
        <section className="card">
          <div className="card-head"><div><h2>Revenue by product group</h2>
            <span className="muted">From line items · {data.itemsCoverage.known.toLocaleString()} of {data.itemsCoverage.total.toLocaleString()} jobs have items synced</span></div></div>
          <div className="card-body">
            {data.byGroup.length === 0 ? <p className="muted">No line items synced for these jobs yet.</p> : (
              <ResponsiveContainer width="100%" height={Math.max(160, Math.min(12, data.byGroup.length) * 28)}>
                <BarChart data={data.byGroup.slice(0, 12)} layout="vertical" margin={{ top: 0, right: 12, left: 0, bottom: 0 }}>
                  <XAxis type="number" tickFormatter={compact} tick={{ fontSize: 11 }} />
                  <YAxis type="category" dataKey="name" width={120} tick={{ fontSize: 11 }} />
                  <Tooltip formatter={tip} />
                  <Bar dataKey="orders" name="Orders" stackId="g" fill={ORDER} animationDuration={700} />
                  <Bar dataKey="quotations" name="Quotations" stackId="g" fill={QUOTE} radius={[0, 4, 4, 0]} animationDuration={700} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </section>
      </div>

      <div className="grid-2">
        <section className="card">
          <div className="card-head"><div><h2>Order size distribution</h2><span className="muted">How many orders fall in each value band ({curLabel(c)})</span></div></div>
          <div className="card-body">
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={data.orderBands} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--line)" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} width={36} />
                <Tooltip formatter={(val: number, name: string) => (name === "Orders" ? [val, "Orders"] : tip(val, name))} />
                <Bar dataKey="count" name="Orders" fill={ORDER} radius={[4, 4, 0, 0]} animationDuration={700} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
        <section className="card">
          <div className="card-head"><div><h2>By delivery country</h2><span className="muted">Orders and quotations value</span></div></div>
          <div className="card-body country-donut">
            <ResponsiveContainer width="100%" height={240}>
              <PieChart>
                <Pie data={countryPie} dataKey="value" nameKey="name" innerRadius={58} outerRadius={92} paddingAngle={2} animationDuration={700}>
                  {countryPie.map((_, i) => <Cell key={i} fill={PIE[i % PIE.length]} />)}
                </Pie>
                <Tooltip formatter={tip} />
              </PieChart>
            </ResponsiveContainer>
            <ul className="donut-legend">
              {countryPie.map((x, i) => <li key={x.name}><i style={{ background: PIE[i % PIE.length] }} />{x.name}<strong>{v(x.value)}</strong></li>)}
            </ul>
          </div>
        </section>
      </div>

      <section className="card">
        <div className="card-head"><div><h2>Top customers</h2><span className="muted">{data.customerCount.toLocaleString()} customers in this view · top 25 by total value</span></div></div>
        <div className="card-body">
          <table className="value-table sales-table">
            <thead><tr><th>#</th><th>Customer</th><th className="num">Orders</th><th className="num">Jobs</th><th className="num">Quotations</th><th className="num">Jobs</th><th aria-label="Split" /></tr></thead>
            <tbody>
              {data.byCustomer.map((x, i) => {
                const sum = x.orders + x.quotations || 1;
                return (
                  <tr key={x.name}>
                    <td className="muted">{i + 1}</td><td>{x.name}</td>
                    <td className="num" title={full(x.orders, c)}>{x.orders ? compact(x.orders) : "—"}</td><td className="num">{x.orderCount || "—"}</td>
                    <td className="num" title={full(x.quotations, c)}>{x.quotations ? compact(x.quotations) : "—"}</td><td className="num">{x.quotationCount || "—"}</td>
                    <td className="split-cell"><span className="split-bar"><span className="split-orders" style={{ width: `${(x.orders / sum) * 100}%` }} /></span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

/** The jobs behind the report, with export and the detail drawer. */
function SalesJobs({ currency, basis, from, to, stage, owner, country, onOpen }: {
  currency: string; scope: string; basis: string; from: string | null; to: string | null;
  stage: string; owner: string; country: string; onOpen: (id: number) => void;
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePreference<number>("pagesize.sales", 25);
  const filters = new URLSearchParams({ currency, dateField: basis === "created" ? "created" : "start" });
  if (from) filters.set("from", from);
  if (to) filters.set("to", to);
  if (stage === "orders") filters.set("state", "3");
  if (stage === "quotations") filters.set("state", "2");
  if (owner) filters.set("owner", owner);
  if (country) filters.set("country", country);
  filters.set("sort", "charge_total"); filters.set("order", "desc");
  const key = filters.toString();
  useEffect(() => { setPage(1); }, [key]);
  const qs = new URLSearchParams(filters);
  qs.set("page", String(page)); qs.set("pageSize", String(apiPageSize(pageSize)));
  const url = `/opportunities?${qs}`;
  const { data, loading } = useLoad(() => api<Page<Opportunity>>(url), [url]);
  const columns: ColumnDef<Opportunity>[] = [
    { key: "number", label: "Number", render: (r) => <code>{r.number ?? `#${r.id}`}</code> },
    { key: "subject", label: "Subject" },
    { key: "member_name", label: "Customer" },
    { key: "owner_name", label: "Salesperson", render: (r) => r.owner_name ?? "—" },
    { key: "state_name", label: "Stage", render: (r) => <span className="chip">{r.state_name ?? "—"}</span> },
    { key: "starts_at", label: "Starts", render: (r) => dateTime(r.starts_at) },
    { key: "charge_total", label: `Value (${curLabel(currency)})`, render: (r) => money(r.charge_total, currency === "Unknown" ? "XXX" : currency) },
    { key: "delivery_country", label: "Country", optional: true, render: (r) => r.delivery_country ?? "—" },
  ];
  return (
    <section className="card">
      <div className="card-head"><div><h2>Jobs in this report</h2><span className="muted">Largest first · click a job for its details</span></div></div>
      <DataTable tableId="sales-jobs" columns={columns} rows={data?.items ?? []} pagination={data?.pagination} onPage={setPage}
        loading={loading && !data} empty="No jobs match these filters." pageSize={pageSize} onPageSize={(n) => { setPageSize(n); setPage(1); }}
        onRowClick={(r) => onOpen(r.id)} exportName={`sales-${currency}`}
        fetchAllForExport={async () => {
          const all = new URLSearchParams(filters); all.set("page", "1"); all.set("pageSize", "100000");
          return (await api<Page<Opportunity>>(`/opportunities?${all}`)).items;
        }} />
    </section>
  );
}
