import { useEffect, useState } from "react";
import { api, post, put, del, type AuthUser } from "./api";
import { Busy, SkeletonList, SkeletonText } from "./Skeleton";
import Drawer from "./Drawer";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
interface Rule {
  id: number; name: string; description: string | null; active: boolean;
  logic: string; dateScope: string; dateFrom: string | null; dateTo: string | null;
  lastMatchCount: number; lastEvaluatedAt: string | null;
  conditions: unknown;
}
interface ProductGroup { id: number; name: string; product_count: number }
interface TreeProduct {
  id: number; name: string; quantity: number | null; chargeTotal: number | null;
  productGroupId: number | null; productGroupName: string | null; kind: "product" | "note";
  titleGroup: string;
}
interface Detail {
  opportunity: {
    id: number; number: string | null; subject: string | null;
    member_name: string | null; starts_at: string | null; state_name: string | null;
    charge_total: number | null;
  };
  itemsFetched: boolean;
  groups: {
    tree: TitleGroup[]; byProductGroup: ProductGroupSummary[];
    totals: { products: number; notes: number; titleGroups: number; chargeTotal: number };
  };
}
interface TitleGroup {
  id: number | null; title: string; path: string; depth: number;
  children: TitleGroup[]; products: TreeProduct[];
}
interface ProductGroupSummary {
  productGroupId: number | null; name: string;
  products: TreeProduct[]; chargeTotal: number;
}
interface Detail {
  opportunity: {
    id: number; number: string | null; subject: string | null;
    member_name: string | null; starts_at: string | null; state_name: string | null;
    charge_total: number | null;
  };
  itemsFetched: boolean;
  groups: {
    tree: TitleGroup[]; byProductGroup: ProductGroupSummary[];
    totals: { products: number; notes: number; titleGroups: number; chargeTotal: number };
  };
}
interface DetailPage {
  results: Detail[];
  pagination: { page: number; pageSize: number; total: number; pages: number };
}

const STATES = [
  { value: 2, label: "Quotation" }, { value: 3, label: "Order / Work Order" },
];
const STATUSES = [
  { value: 0, label: "Open" }, { value: 1, label: "Provisional" },
  { value: 5, label: "Reserved" }, { value: 20, label: "Active" },
  { value: 40, label: "Completed" }, { value: 50, label: "Cancelled" },
  { value: 60, label: "Lost" }, { value: 70, label: "Dead" }, { value: 80, label: "Postponed" },
];
const SCOPES = [
  { value: "all", label: "Any time" }, { value: "today", label: "Today" },
  { value: "tomorrow", label: "Tomorrow" }, { value: "next_7_days", label: "Next 7 days" },
  { value: "next_30_days", label: "Next 30 days" }, { value: "this_week", label: "This week" },
  { value: "next_week", label: "Next week" }, { value: "custom", label: "Custom range…" },
];
const TEMPLATES = [
  {
    icon: "▣", name: "Jobs with IT products",
    desc: "Find jobs that include equipment from the IT product group.",
    conditions: { type: "group", logic: "AND", children: [{ type: "product_group", op: "name_contains", value: "IT" }] },
    dateScope: "all",
  },
  {
    icon: "♫", name: "Jobs with Audio products",
    desc: "Find jobs using equipment from the Audio product group.",
    conditions: { type: "group", logic: "AND", children: [{ type: "product_group", op: "name_contains", value: "Audio" }] },
    dateScope: "all",
  },
  {
    icon: "☀", name: "Jobs with Lighting products",
    desc: "Find jobs using equipment from the Lighting product group.",
    conditions: { type: "group", logic: "AND", children: [{ type: "product_group", op: "name_contains", value: "Lighting" }] },
    dateScope: "all",
  },
  {
    icon: "✓", name: "Work Orders this week",
    desc: "Jobs that became orders and start this week.",
    conditions: { type: "group", logic: "AND", children: [{ type: "field", field: "state", op: "eq", value: 3 }] },
    dateScope: "this_week",
  },
  {
    icon: "◷", name: "Jobs starting tomorrow",
    desc: "Everything on tomorrow's schedule.",
    conditions: { type: "group", logic: "AND", children: [{ type: "date", field: "starts_at", op: "in_scope", scope: "tomorrow" }] },
    dateScope: "all",
  },
];

const date = (v: string | null) => {
  if (!v) return "—";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleDateString();
};
const ago = (v: string | null) => {
  if (!v) return "never";
  const mins = Math.round((Date.now() - new Date(v).getTime()) / 60000);
  if (!Number.isFinite(mins) || mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const h = Math.round(mins / 60);
  return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
};

// ---------------------------------------------------------------------------
// Result drill-down
// ---------------------------------------------------------------------------
function TitleTree({ groups, depth = 0 }: { groups: TitleGroup[]; depth?: number }) {
  if (!groups.length) return <p className="muted">No title groups recorded.</p>;
  return (
    <div className="title-tree">
      {groups.map((g, i) => (
        <div key={`${g.path}-${i}`} className="title-node" style={{ marginLeft: depth * 16 }}>
          <div className="title-head">
            <span className="title-icon">{depth === 0 ? "▤" : "▸"}</span>
            <strong>{g.title}</strong>
            <span className="muted">{g.products.length} product{g.products.length === 1 ? "" : "s"}</span>
          </div>
          {g.products.length > 0 && (
            <ul className="product-list">
              {g.products.map((p) => (
                <li key={p.id}>
                  <span className="product-name">{p.name}</span>
                  <span className="muted">{p.quantity != null ? `× ${p.quantity}` : ""}</span>
                  <span className="group-chip">{p.productGroupName ?? "Unassigned"}</span>
                </li>
              ))}
            </ul>
          )}
          {g.children.length > 0 && <TitleTree groups={g.children} depth={depth + 1} />}
        </div>
      ))}
    </div>
  );
}

function DetailView({ detail, user }: { detail: Detail; user: AuthUser }) {
  const [tab, setTab] = useState<"titles" | "groups">("titles");
  const o = detail.opportunity;
  return (
    <div className="detail-panel">
      <div className="detail-head">
        <div>
          <code>{o.number ?? ((user.role === "super_admin" || user.role === "admin") ? `#${o.id}` : "—")}</code>
          <h3>{o.subject ?? "Untitled job"}</h3>
          <p className="muted">{o.member_name ?? "Unknown customer"} · {date(o.starts_at)} · {o.state_name ?? "Unknown stage"}</p>
        </div>
      </div>
      {!detail.itemsFetched ? (
        <p className="note">Line items have not been fetched for this job yet. Run a sync to see its products.</p>
      ) : (
        <>
          <div className="detail-tabs">
            <button className={`btn small ${tab === "titles" ? "active" : ""}`} onClick={() => setTab("titles")}>
              By title group ({detail.groups.totals.titleGroups})
            </button>
            <button className={`btn small ${tab === "groups" ? "active" : ""}`} onClick={() => setTab("groups")}>
              By product group ({detail.groups.byProductGroup.length})
            </button>
          </div>
          {tab === "titles" ? <TitleTree groups={detail.groups.tree} /> : (
            <div className="group-summary">
              {detail.groups.byProductGroup.map((g) => (
                <div className="group-card" key={String(g.productGroupId)}>
                  <div className="group-card-head">
                    <strong>{g.name}</strong>
                    <span>{g.name === "Text items" ? `${g.products.length} lines` : `${g.products.length} products`}</span>
                  </div>
                  <ul className="product-list compact">
                    {g.products.slice(0, 12).map((p) => (
                      <li key={p.id}>
                        <span className="product-name">{p.name}</span>
                        <span className="muted">in {p.titleGroup}</span>
                        <span className="qty">× {p.quantity ?? 1}</span>
                      </li>
                    ))}
                    {g.products.length > 12 && <li className="muted">+ {g.products.length - 12} more…</li>}
                  </ul>
                </div>
              ))}
            </div>
          )}
          {detail.groups.totals.notes > 0 && (
            <p className="note">{detail.groups.totals.notes} text/note line{detail.groups.totals.notes === 1 ? "" : "s"} omitted from product totals.</p>
          )}
        </>
      )}
    </div>
  );
}

function RuleResults({ rule, onClose, user }: {
  rule: Rule; onClose: () => void; user: AuthUser;
}) {
  const [page, setPage] = useState(1);
  const ruleScope = ["all", "today", "tomorrow", "next_7_days", "next_30_days", "this_week", "next_week"].includes(rule.dateScope)
    ? rule.dateScope
    : (rule.dateFrom && rule.dateTo ? "custom" : "all");
  const [scope, setScope] = useState(ruleScope);
  const [from, setFrom] = useState(rule.dateFrom ?? "");
  const [to, setTo] = useState(rule.dateTo ?? "");
  const [periodOpen, setPeriodOpen] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [view, setView] = useState<"list" | "detail">("list");
  const params = new URLSearchParams({ page: String(page), pageSize: "10", scope });
  if (scope === "custom" && from && to) { params.set("from", from); params.set("to", to); }
  const { data, error, loading } = useLoader(
    () => api<DetailPage>(`/rules/${rule.id}/matches/detail?${params}`),
    [rule.id, page, scope, from, to],
  );
  useEffect(() => {
    setView("list"); setDetail(null); setPage(1);
  }, [rule.id, scope, from, to]);

  async function open(id: number) {
    setView("detail"); setDetail(null);
    try {
      const res = await api<Detail>(`/opportunities/${id}`);
      setDetail(res as unknown as Detail);
    } catch { setDetail(null); }
  }

  return (
    <Drawer
      open
      onClose={onClose}
      title={view === "detail" ? "Opportunity detail" : `${rule.name} — results`}
      subtitle={view === "detail"
        ? "Products and title groups for this job"
        : "Jobs in this period containing your department's products"}
      wide
    >
      {view === "detail" ? (
        <>
          <button className="btn small" onClick={() => { setView("list"); setDetail(null); }}>
            ‹ Back to results
          </button>
          <div style={{ marginTop: 12 }}>
            {detail ? <DetailView detail={detail} user={user} /> : (
              <div className="detail-panel"><SkeletonText lines={5} /></div>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="rule-window-bar" style={{ marginBottom: 14 }}>
            <div className="toolbar">
              <span className="chip">Rule window: {SCOPES.find((s) => s.value === ruleScope)?.label ?? "Custom range"}</span>
              <strong>{data?.pagination.total ?? 0} jobs</strong>
              <button className="btn small" onClick={() => setPeriodOpen((v) => !v)}>
                {periodOpen ? "Hide period options" : "Review a different period"}
              </button>
            </div>
            {periodOpen && (
              <div className="toolbar" style={{ marginTop: 10 }}>
                <select value={scope} onChange={(e) => { setScope(e.target.value); setPage(1); }}>
                  <option value="all">All time</option><option value="this_week">This week</option>
                  <option value="next_7_days">Next 7 days</option><option value="next_30_days">Next 30 days</option>
                  <option value="this_year">This year</option><option value="custom">Custom range…</option>
                </select>
                {scope === "custom" && <>
                  <input type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
                  <input type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} />
                </>}
                <button className="btn small" onClick={() => {
                  setScope(ruleScope); setFrom(rule.dateFrom ?? ""); setTo(rule.dateTo ?? ""); setPage(1);
                }}>Reset to rule window</button>
              </div>
            )}
          </div>
          {loading ? <SkeletonList rows={4} /> : error ? <p className="error-box">{error}</p> :
            data && data.results.length === 0 ? <p className="empty">No matches yet — run the rule first.</p> : (
              <>
                <div className="result-list">
                  {(data?.results ?? []).map((r) => {
                    const o = r.opportunity;
                    return (
                      <div className="result-item" key={o.id}>
                        <button className="result-row" onClick={() => open(o.id)}>
                          <span className="chevron">▸</span>
                          <code>{o.number ?? ((user.role === "super_admin" || user.role === "admin") ? `#${o.id}` : "—")}</code>
                          <span className="result-subject">{o.subject ?? "Untitled job"}</span>
                          <span className="muted">{o.member_name ?? "—"}</span>
                          <span className="muted">{date(o.starts_at)}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
                {(data?.pagination.pages ?? 0) > 1 && (
                  <div className="pager">
                    <button className="btn small" disabled={page <= 1} onClick={() => setPage(page - 1)}>‹ Prev</button>
                    <span>Page {page} of {data?.pagination.pages}</span>
                    <button className="btn small" disabled={page >= (data?.pagination.pages ?? 1)} onClick={() => setPage(page + 1)}>Next ›</button>
                  </div>
                )}
              </>
            )}
        </>
      )}
    </Drawer>
  );
}

function useLoader<T>(loader: () => Promise<T>, deps: unknown[]) {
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
// Friendly builder
// ---------------------------------------------------------------------------
type Kind = "product_group" | "state" | "status" | "starts" | "duration";
const KIND_LABELS: Record<Kind, string> = {
  product_group: "use equipment from a product group",
  state: "are at a particular stage",
  status: "have a particular status",
  starts: "start within a date range",
  duration: "run longer than a number of days",
};

interface Condition { kind: Kind; group?: string; state?: number; status?: number; scope?: string; from?: string; to?: string; days?: number }

function conditionToJson(c: Condition) {
  switch (c.kind) {
    case "product_group":
      return { type: "product_group", op: "name_contains", value: c.group ?? "" };
    case "state":
      return { type: "field", field: "state", op: "eq", value: c.state ?? 3 };
    case "status":
      return { type: "field", field: "status", op: "eq", value: c.status ?? 0 };
    case "starts":
      return c.scope === "custom"
        ? { type: "date", field: "starts_at", op: "between", value: c.from, valueTo: c.to }
        : { type: "date", field: "starts_at", op: "in_scope", scope: c.scope ?? "next_7_days" };
    case "duration":
      return { type: "duration", scope: "total", quantifier: "any", op: "gt", value: c.days ?? 1, unit: "days" };
  }
}

function FriendlyBuilder({ groups, onCreated }: { groups: ProductGroup[]; onCreated: () => void }) {
  const [name, setName] = useState("");
  const [conditions, setConditions] = useState<Condition[]>([
    { kind: "product_group", group: groups[0]?.name ?? "IT" },
  ]);
  const [scope, setScope] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function update(index: number, patch: Partial<Condition>) {
    setConditions((prev) => prev.map((c, i) => (i === index ? { ...c, ...patch } : c)));
  }

  async function save() {
    if (!name.trim()) { setMessage("Give your rule a name first."); return; }
    if (scope === "custom" && (!from || !to)) { setMessage("Choose both dates for the custom range."); return; }
    if (conditions.some((c) => c.kind === "starts" && c.scope === "custom" && (!c.from || !c.to))) {
      setMessage("Choose both dates for the start-date range."); return;
    }
    setBusy(true); setMessage(null);
    try {
      await post("/rules", {
        name: name.trim(),
        conditions: { type: "group", logic: "AND", children: conditions.map(conditionToJson) },
        dateScope: scope === "custom" ? "all" : scope,
        ...(scope === "custom" ? { dateFrom: from, dateTo: to } : {}),
      });
      setName(""); setMessage("Rule created. Click Run to see its results."); onCreated();
    } catch (e) { setMessage(`Could not create rule: ${e instanceof Error ? e.message : String(e)}`); }
    finally { setBusy(false); }
  }

  return (
    <div className="builder">
      <div className="builder-row">
        <label className="field name-field">Rule name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. IT gear out this week" />
        </label>
        <label className="field">Look at jobs
          <select value={scope} onChange={(e) => setScope(e.target.value)}>
            {SCOPES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
        </label>
        {scope === "custom" && (
          <div className="range">
            <label className="field">From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label className="field">To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          </div>
        )}
      </div>
      <div className="conditions">
        {conditions.map((c, i) => (
          <div className="condition-row" key={i}>
            <span className="cond-word">{i === 0 ? "where the job" : "and the job"}</span>
            <select value={c.kind} onChange={(e) => update(i, { kind: e.target.value as Kind })}>
              {(Object.keys(KIND_LABELS) as Kind[]).map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
            </select>
            {c.kind === "product_group" && (
              <select value={c.group ?? ""} onChange={(e) => update(i, { group: e.target.value })}>
                {groups.length === 0 && <option value="">No groups synced</option>}
                {groups.map((g) => <option key={g.id} value={g.name}>{g.name} ({g.product_count})</option>)}
              </select>
            )}
            {c.kind === "state" && (
              <select value={c.state ?? 3} onChange={(e) => update(i, { state: Number(e.target.value) })}>
                {STATES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
            )}
            {c.kind === "status" && (
              <select value={c.status ?? 0} onChange={(e) => update(i, { status: Number(e.target.value) })}>
                {STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
            )}
            {c.kind === "starts" && (
              <>
                <select value={c.scope ?? "next_7_days"} onChange={(e) => update(i, { scope: e.target.value })}>
                  {SCOPES.filter((s) => s.value !== "all").map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                </select>
                {c.scope === "custom" && (
                  <div className="range">
                    <input type="date" value={c.from ?? ""} onChange={(e) => update(i, { from: e.target.value })} />
                    <input type="date" value={c.to ?? ""} onChange={(e) => update(i, { to: e.target.value })} />
                  </div>
                )}
              </>
            )}
            {c.kind === "duration" && (
              <>
                <span className="cond-word">more than</span>
                <input className="small-input" type="number" min={1} value={c.days ?? 1}
                  onChange={(e) => update(i, { days: Number(e.target.value) })} />
                <span className="cond-word">days</span>
              </>
            )}
            {conditions.length > 1 && (
              <button className="btn small danger" onClick={() => setConditions((p) => p.filter((_, j) => j !== i))}>Remove</button>
            )}
          </div>
        ))}
      </div>
      <div className="builder-foot">
        <button className="btn" onClick={() => setConditions((p) => [...p, { kind: "product_group", group: groups[0]?.name ?? "IT" }])}>
          + Add another condition
        </button>
        <button className="btn primary" disabled={busy} onClick={save}>
          <Busy busy={busy} busyLabel="Creating…">Create rule</Busy>
        </button>
      </div>
      {message && <p className="note">{message}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------
export default function RulesPage({ user }: { user: AuthUser }) {
  const { data: rules, error, loading, reload } = useLoader(() => api<Rule[]>("/rules"), []);
  const { data: groups } = useLoader(() => api<ProductGroup[]>("/product-groups"), []);
  const [showBuilder, setShowBuilder] = useState(false);
  const [activeRule, setActiveRule] = useState<Rule | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function addTemplate(t: (typeof TEMPLATES)[number]) {
    setBusy(true);
    try {
      await post("/rules", { name: t.name, description: t.desc, conditions: t.conditions, dateScope: t.dateScope });
      setMessage(`Added "${t.name}".`); reload();
    } catch (e) { setMessage(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  const [runningId, setRunningId] = useState<number | null>(null);

  async function run(rule: Rule) {
    setBusy(true); setRunningId(rule.id);
    try {
      const res = await post<{ matchedIds: number[]; newIds: number[]; unavailableCount: number }>(`/rules/${rule.id}/evaluate`);
      setMessage(`${rule.name}: ${res.matchedIds.length} matches, ${res.newIds.length} new, ${res.unavailableCount} unavailable.`);
      reload();
      setActiveRule(rule);
    } catch (e) { setMessage(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); setRunningId(null); }
  }

  async function evaluateAll() {
    setBusy(true);
    try {
      const res = await post<Array<{ ruleName: string; matchedIds: number[]; newIds: number[]; unavailableCount: number }>>("/rules/evaluate-all");
      setMessage(res.length ? res.map((r) => `${r.ruleName}: ${r.matchedIds.length} matches (${r.newIds.length} new, ${r.unavailableCount} unavailable)`).join(" · ") : "No active rules.");
      reload();
    } catch (e) { setMessage(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  return (
    <div className="stack">
      <div className="card">
        <div className="card-head"><h2>Ready-made checks</h2><span className="muted">One click — no setup needed</span></div>
        <div className="card-body">
          <div className="templates">
            {TEMPLATES.map((t) => {
              const exists = (rules ?? []).some((r) => r.name === t.name);
              return (
                <div className="template" key={t.name}>
                  <div className="template-icon">{t.icon}</div>
                  <div className="template-text"><strong>{t.name}</strong><p>{t.desc}</p></div>
                  <button className="btn small" disabled={exists || busy} onClick={() => addTemplate(t)}>
                    {exists ? "Added" : "Add rule"}
                  </button>
                </div>
              );
            })}
          </div>
          <div className="builder-toggle">
            <button className="btn" onClick={() => setShowBuilder((v) => !v)}>
              {showBuilder ? "Hide custom builder" : "Build my own rule"}
            </button>
          </div>
          {showBuilder && <FriendlyBuilder groups={groups ?? []} onCreated={reload} />}
        </div>
      </div>

      {message && <p className="note">{message}</p>}

      <div className="card">
        <div className="card-head">
          <h2>Your monitoring rules</h2>
          <button className="btn primary" disabled={busy} onClick={evaluateAll}>
            <Busy busy={busy} busyLabel="Evaluating…">Run all rules</Busy>
          </button>
        </div>
        <div className="card-body">
          {loading ? <SkeletonList rows={3} /> : error ? <p className="error-box">{error}</p> :
            (rules ?? []).length === 0 ? <p className="empty">No rules yet — add one above.</p> : (
              <div className="rule-list">
                {(rules ?? []).map((r) => (
                  <div className={`rule-card ${activeRule?.id === r.id ? "selected" : ""}`} key={r.id}>
                    <div className="rule-main">
                      <div className="rule-title">
                        <span className={`dot ${r.active ? "green" : "grey"}`} />
                        <strong>{r.name}</strong>
                        {r.description && <span className="muted">— {r.description}</span>}
                      </div>
                      <div className="rule-meta">
                        <span>Window: <b>{SCOPES.find((s) => s.value === r.dateScope)?.label ?? r.dateScope}</b></span>
                        <span>Last run: <b>{ago(r.lastEvaluatedAt)}</b></span>
                      </div>
                    </div>
                    <div className="rule-actions">
                      <button className="btn small" onClick={() => run(r)} disabled={busy}>
                        <Busy busy={runningId === r.id} busyLabel="Running…">Run</Busy>
                      </button>
                      <button className="btn small primary" onClick={() => setActiveRule(r)}>View results</button>
                      <button className="btn small" onClick={async () => { await put(`/rules/${r.id}`, { ...r, active: !r.active }); reload(); }}>
                        {r.active ? "Disable" : "Enable"}
                      </button>
                      <button className="btn small danger" onClick={async () => { await del(`/rules/${r.id}`); if (activeRule?.id === r.id) setActiveRule(null); reload(); }}>Delete</button>
                    </div>
                  </div>
                ))}
              </div>
            )}
        </div>
      </div>
      {activeRule && <RuleResults rule={activeRule} user={user} onClose={() => setActiveRule(null)} />}
    </div>
  );
}
