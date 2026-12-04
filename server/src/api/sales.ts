/**
 * Sales module API: order and quotation value reports.
 *
 * - Read-only like everything else: computed from the locally synced copy.
 * - Gated by `requireSales` (role "Sales module" + value permission, or the
 *   super admin), and built on the caller's visibility-scoped job list, so
 *   department-restricted roles only ever see their own groups' jobs.
 * - Currencies are never added together: every value figure is for one
 *   currency (the request's `currency`, default the largest by order value).
 */
import type { Request, Response, Router } from "express";
import { all } from "../db/index.js";
import { requireSales } from "../auth/index.js";
import { itemsSignal, type Visibility } from "../auth/scope.js";
import { bucketKey, parseInstant, addDays, todayInZone } from "../domain/duration.js";
import { inDayRange } from "../domain/display.js";

type Row = Record<string, unknown>;
export interface SalesDeps {
  allOpportunities: (req: Request) => Row[];
  vis: (req: Request) => Visibility;
  tz: () => string;
}

// ---------------------------------------------------------------------------
// Line-item value per job and product group (cached; invalidated by syncs)
// ---------------------------------------------------------------------------
let groupValueCache: { signal: string; byOpp: Map<number, Array<{ gid: number; value: number }>> } | null = null;

export function groupValues(): Map<number, Array<{ gid: number; value: number }>> {
  const signal = itemsSignal().key;
  if (groupValueCache && groupValueCache.signal === signal) return groupValueCache.byOpp;
  const rows = all<{ opp: number; gid: number | null; value: number | null }>(
    `SELECT i.opportunity_id opp, COALESCE(p.product_group_id, i.product_group_id) gid, SUM(i.charge_total) value
       FROM opportunity_items i LEFT JOIN products p ON p.id = i.product_id
      WHERE i.item_type = 'Product' AND COALESCE(i.is_group, 0) = 0 AND COALESCE(i.is_subtotal, 0) = 0
        AND i.charge_total IS NOT NULL
      GROUP BY 1, 2`,
  );
  const byOpp = new Map<number, Array<{ gid: number; value: number }>>();
  for (const r of rows) {
    if (r.gid == null || !r.value) continue;
    const list = byOpp.get(Number(r.opp));
    const entry = { gid: Number(r.gid), value: Number(r.value) };
    if (list) list.push(entry); else byOpp.set(Number(r.opp), [entry]);
  }
  groupValueCache = { signal, byOpp };
  return byOpp;
}

// ---------------------------------------------------------------------------
// Parameters
// ---------------------------------------------------------------------------
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const SCOPES = ["this_year", "last_year", "last_12_months", "this_month", "last_month", "this_quarter", "all"] as const;
type Scope = (typeof SCOPES)[number] | "custom";

/** [from, to] calendar days for a sales period (null = open-ended). */
export function salesRange(scope: Scope, today: string, from?: string | null, to?: string | null): { from: string | null; to: string | null } {
  const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
  const pad = (n: number) => String(n).padStart(2, "0");
  const monthStart = (yy: number, mm: number) => `${yy}-${pad(mm)}-01`;
  const monthEnd = (yy: number, mm: number) => new Date(Date.UTC(yy, mm, 0)).toISOString().slice(0, 10);
  switch (scope) {
    case "custom": return { from: isDay(from) ? from : null, to: isDay(to) ? to : null };
    case "all": return { from: null, to: null };
    case "last_year": return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
    case "this_month": return { from: monthStart(y, m), to: monthEnd(y, m) };
    case "last_month": { const yy = m === 1 ? y - 1 : y, mm = m === 1 ? 12 : m - 1; return { from: monthStart(yy, mm), to: monthEnd(yy, mm) }; }
    case "this_quarter": { const q = Math.floor((m - 1) / 3) * 3 + 1; return { from: monthStart(y, q), to: monthEnd(y, q + 2) }; }
    case "last_12_months": return { from: addDays(today, -364), to: today };
    default: return { from: `${y}-01-01`, to: `${y}-12-31` };
  }
}

/** Order-value bands for the distribution chart (in the chosen currency). */
const BANDS: Array<{ label: string; max: number }> = [
  { label: "< 10k", max: 10_000 }, { label: "10k–50k", max: 50_000 }, { label: "50k–100k", max: 100_000 },
  { label: "100k–250k", max: 250_000 }, { label: "250k–500k", max: 500_000 }, { label: "500k–1M", max: 1_000_000 },
  { label: "≥ 1M", max: Infinity },
];

interface Agg { orders: number; quotations: number; orderCount: number; quotationCount: number }
const emptyAgg = (): Agg => ({ orders: 0, quotations: 0, orderCount: 0, quotationCount: 0 });
const round2 = (n: number) => Math.round(n * 100) / 100;

export function registerSalesRoutes(api: Router, deps: SalesDeps): void {
  api.get("/sales/summary", requireSales, (req: Request, res: Response) => {
    const q = req.query as Record<string, unknown>;
    const zone = deps.tz();
    const scope: Scope = SCOPES.includes(q.scope as (typeof SCOPES)[number]) ? q.scope as Scope : q.scope === "custom" ? "custom" : "this_year";
    const range = salesRange(scope, todayInZone(zone), q.from as string, q.to as string);
    const dateField = q.basis === "created" ? "crm_created_at" : "starts_at";
    const stage = q.stage === "orders" ? 3 : q.stage === "quotations" ? 2 : null;
    const owner = q.owner != null && q.owner !== "" ? Number(q.owner) : null;
    const country = typeof q.country === "string" && q.country ? q.country : null;

    // Period + filters (not currency yet: we list every currency first).
    const inPeriod = deps.allOpportunities(req).filter((r) => {
      const s = Number(r.state);
      if (s !== 2 && s !== 3) return false;
      if (stage != null && s !== stage) return false;
      if (owner != null && Number(r.owned_by) !== owner) return false;
      if (country && String(r.country_code ?? "") !== country) return false;
      return inDayRange(r[dateField], range.from, range.to, zone);
    });

    const curTotals = new Map<string, Agg>();
    for (const r of inPeriod) {
      const cur = r.currency ? String(r.currency) : "Unknown";
      const a = curTotals.get(cur) ?? emptyAgg();
      const v = Number(r.charge_total) || 0;
      if (Number(r.state) === 3) { a.orders += v; a.orderCount++; } else { a.quotations += v; a.quotationCount++; }
      curTotals.set(cur, a);
    }
    const currencies = [...curTotals.entries()]
      .map(([currency, a]) => ({ currency, orders: round2(a.orders), quotations: round2(a.quotations), jobs: a.orderCount + a.quotationCount }))
      .sort((a, b) => (a.currency === "Unknown" ? 1 : 0) - (b.currency === "Unknown" ? 1 : 0) || b.orders + b.quotations - (a.orders + a.quotations));
    const currency = typeof q.currency === "string" && curTotals.has(q.currency) ? q.currency : currencies[0]?.currency ?? null;
    const rows = inPeriod.filter((r) => (r.currency ? String(r.currency) : "Unknown") === currency);

    // Aggregations (one pass each; small sets).
    const total = emptyAgg();
    const byMonth = new Map<string, Agg>();
    const byOwner = new Map<string, Agg & { id: number | null; name: string }>();
    const byCustomer = new Map<string, Agg & { id: number | null; name: string }>();
    const byCountry = new Map<string, Agg & { code: string | null; name: string }>();
    const bands = BANDS.map((b) => ({ label: b.label, count: 0, value: 0 }));
    let largest: Row | null = null;
    const add = (a: Agg, isOrder: boolean, v: number) => {
      if (isOrder) { a.orders += v; a.orderCount++; } else { a.quotations += v; a.quotationCount++; }
    };
    for (const r of rows) {
      const isOrder = Number(r.state) === 3;
      const v = Number(r.charge_total) || 0;
      add(total, isOrder, v);
      const d = parseInstant(r[dateField]);
      if (d) { const k = bucketKey(d, "month", zone); const a = byMonth.get(k) ?? emptyAgg(); add(a, isOrder, v); byMonth.set(k, a); }
      const ownerName = r.owner_name ? String(r.owner_name) : "Unassigned";
      const o = byOwner.get(ownerName) ?? { ...emptyAgg(), id: r.owned_by == null ? null : Number(r.owned_by), name: ownerName };
      add(o, isOrder, v); byOwner.set(ownerName, o);
      const custName = r.member_name ? String(r.member_name) : "Unknown customer";
      const c = byCustomer.get(custName) ?? { ...emptyAgg(), id: r.member_id == null ? null : Number(r.member_id), name: custName };
      add(c, isOrder, v); byCustomer.set(custName, c);
      const ctry = r.delivery_country ? String(r.delivery_country) : "No country";
      const k2 = byCountry.get(ctry) ?? { ...emptyAgg(), code: r.country_code == null ? null : String(r.country_code), name: ctry };
      add(k2, isOrder, v); byCountry.set(ctry, k2);
      if (isOrder) {
        const band = BANDS.findIndex((b) => v < b.max);
        bands[band].count++; bands[band].value += v;
        if (!largest || v > (Number(largest.charge_total) || 0)) largest = r;
      }
    }

    // Revenue by product group from line items (only jobs whose items are synced;
    // department-restricted roles only see their own groups).
    const allowed = deps.vis(req).groups;
    const gv = groupValues();
    const groupNames = new Map(all<{ id: number; name: string }>("SELECT id, name FROM product_groups").map((g) => [Number(g.id), g.name]));
    const byGroup = new Map<number, Agg & { id: number; name: string }>();
    let itemsKnown = 0;
    for (const r of rows) {
      const lines = gv.get(Number(r.id));
      if (Number(r.items_fetched) === 1) itemsKnown++;
      if (!lines) continue;
      const isOrder = Number(r.state) === 3;
      for (const { gid, value } of lines) {
        if (allowed && !allowed.has(gid)) continue;
        const g = byGroup.get(gid) ?? { ...emptyAgg(), id: gid, name: groupNames.get(gid) ?? `Group #${gid}` };
        add(g, isOrder, value); byGroup.set(gid, g);
      }
    }

    const finish = <T extends Agg>(a: T) => ({ ...a, orders: round2(a.orders), quotations: round2(a.quotations) });
    const byValue = <T extends Agg>(a: T, b: T) => b.orders + b.quotations - (a.orders + a.quotations);
    const months = fillMonths([...byMonth.keys()], range);
    const L = largest as Row | null;

    res.json({
      range: { scope, ...range }, basis: dateField === "crm_created_at" ? "created" : "start",
      currency, currencies,
      kpis: {
        ordersValue: round2(total.orders), quotationsValue: round2(total.quotations),
        orderCount: total.orderCount, quotationCount: total.quotationCount,
        averageOrder: total.orderCount ? round2(total.orders / total.orderCount) : null,
        ordersShare: total.orderCount + total.quotationCount ? total.orderCount / (total.orderCount + total.quotationCount) : null,
        largestOrder: L ? { id: L.id, number: L.number, subject: L.subject, customer: L.member_name, value: round2(Number(L.charge_total) || 0) } : null,
      },
      byMonth: months.map((m) => ({ month: m, ...finish(byMonth.get(m) ?? emptyAgg()) })),
      byOwner: [...byOwner.values()].sort(byValue).map(finish),
      byCustomer: [...byCustomer.values()].sort(byValue).slice(0, 25).map(finish),
      customerCount: byCustomer.size,
      byCountry: [...byCountry.values()].sort(byValue).map(finish),
      byGroup: [...byGroup.values()].sort(byValue).map(finish),
      orderBands: bands.map((b) => ({ ...b, value: round2(b.value) })),
      itemsCoverage: { known: itemsKnown, total: rows.length },
    });
  });
}

/** Every month between the range ends (or the data's own span), so charts have no gaps. */
function fillMonths(seen: string[], range: { from: string | null; to: string | null }): string[] {
  const sorted = [...seen].sort();
  const first = range.from ? range.from.slice(0, 7) : sorted[0];
  const last = range.to ? range.to.slice(0, 7) : sorted[sorted.length - 1];
  if (!first || !last) return sorted;
  const out: string[] = [];
  let [y, m] = first.split("-").map(Number);
  const [ly, lm] = last.split("-").map(Number);
  for (let guard = 0; (y < ly || (y === ly && m <= lm)) && guard < 240; guard++) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m++; if (m > 12) { m = 1; y++; }
  }
  return out;
}

