/**
 * REST API for the Current RMS monitoring dashboard.
 *
 * IMPORTANT: read-only with respect to Current RMS.
 *
 * The POST/PUT/DELETE routes below only ever touch the LOCAL SQLite database
 * (monitoring rules, notifications, settings) or trigger a local sync pull.
 * The `crm/http.ts` transport exposes GET only, so no route here can write
 * back to Current RMS — that guarantee is enforced structurally.
 */
import { Router, type Request, type Response } from "express";
import fs from "node:fs";
import path from "node:path";
import { all, get, run, getSetting } from "../db/index.js";
import { config, publicConfig } from "../config.js";
import { startSync, getLastSuccessfulSync, isSyncRunning } from "../sync/engine.js";
import type { SyncEntity } from "../crm/types.js";
import { requireManager, parsePermissions } from "../auth/index.js";
import { visibilityFor, opportunityIdsForGroups, itemsSignal, type Visibility } from "../auth/scope.js";
import { resolveTimeZone, bucketKey, parseInstant, resolveDateScope, startOfDay, addDays, todayInZone } from "../domain/duration.js";
import { inDayRange, dayKey } from "../domain/display.js";
import { buildItemTree } from "../domain/itemTree.js";
import { registerSalesRoutes, groupValues } from "./sales.js";
import { windowStart } from "../sync/engine.js";
import {
  createRule,
  updateRule,
  deleteRule,
  listRules,
  getRule,
  evaluateRule,
  evaluateRuleById,
  evaluateAllRulesFresh,
  listRuleMatches,
  loadDataset,
  ConditionError,
} from "../monitoring/rules.js";

const tz = () => resolveTimeZone(config.crm.timeZone);

/** Safe scalar sort columns (keep in sync with SORT_FIELDS in web/src/App.tsx). */
const SORT_COLUMNS = new Set([
  "id", "number", "subject", "state", "status", "starts_at", "ends_at", "setup_starts_at",
  "charge_total", "member_name", "project_name", "crm_updated_at", "duration_minutes",
  "owner_name", "delivery_country", "venue", "reference", "chargeable_days", "currency",
  // product catalogue columns
  "name", "barcode", "description", "active", "stock_method", "allowed_stock_type",
  "product_group_id", "replacement_charge", "weight", "tag_list", "times_used", "recent_jobs",
  "last_used_at", "group_name",
]);

interface ListQuery {
  page?: unknown; pageSize?: unknown; sort?: unknown; order?: unknown;
  q?: unknown; state?: unknown; status?: unknown; scope?: unknown;
  workOrdersOnly?: unknown; from?: unknown; to?: unknown;
  country?: unknown; owner?: unknown; venue?: unknown; group?: unknown;
  currency?: unknown; dateField?: unknown;
}

function intParam(v: unknown, fallback: number, min: number, max: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : fallback;
}

function listParams(req: Request) {
  const q = (req.query ?? {}) as ListQuery;
  return {
    page: intParam(q.page, 1, 1, 100_000),
    pageSize: intParam(q.pageSize, 25, 1, 100_000),
    // "upcoming" (the list default): today and future jobs soonest first, then past jobs newest first.
    sort: typeof q.sort === "string" && (SORT_COLUMNS.has(q.sort) || q.sort === "upcoming") ? q.sort : "starts_at",
    order: q.order === "desc" ? "DESC" : "ASC",
    search: typeof q.q === "string" ? q.q.trim().toLowerCase() : "",
    state: q.state !== undefined ? Number(q.state) : null,
    status: q.status !== undefined ? Number(q.status) : null,
    workOrdersOnly: q.workOrdersOnly === "true" || q.workOrdersOnly === "1",
    from: typeof q.from === "string" ? q.from : null,
    to: typeof q.to === "string" ? q.to : null,
    country: typeof q.country === "string" && q.country ? q.country : null,
    owner: q.owner !== undefined && q.owner !== "" ? Number(q.owner) : null,
    venue: q.venue !== undefined && q.venue !== "" ? Number(q.venue) : null,
    group: q.group !== undefined && q.group !== "" && Number.isInteger(Number(q.group)) ? Number(q.group) : null,
    /** Sales detail: only jobs priced in this currency ("Unknown" = no venue country). */
    currency: typeof q.currency === "string" && q.currency ? q.currency : null,
    /** Which date from/to applies to: the job's start (default) or when it was created. */
    dateField: q.dateField === "created" ? "crm_created_at" as const : "starts_at" as const,
  };
}

/** Ids of opportunities with at least one line item in the product group. */
function opportunityIdsWithGroup(groupId: number): Set<number> {
  return new Set(all<{ id: number }>(
    `SELECT DISTINCT i.opportunity_id id
       FROM opportunity_items i LEFT JOIN products p ON p.id = i.product_id
      WHERE COALESCE(p.product_group_id, i.product_group_id) = ?`,
    [groupId],
  ).map((r) => Number(r.id)));
}

/** Apply the common list filters to an in-memory row set. */
function filterRows(rows: Record<string, unknown>[], req: Request): Record<string, unknown>[] {
  const p = listParams(req);
  const inGroup = p.group != null ? opportunityIdsWithGroup(p.group) : null;
  return rows.filter((r) => {
    if (inGroup && !inGroup.has(Number(r.id))) return false;
    if (p.workOrdersOnly && Number(r.is_work_order) !== 1) return false;
    if (p.state !== null && Number(r.state) !== p.state) return false;
    if (p.status !== null && Number(r.status) !== p.status) return false;
    if (p.search) {
      const hay = [r.number, r.subject, r.member_name, r.project_name, r.reference, r.owner_name]
        .map((v) => String(v ?? "").toLowerCase())
        .join(" ");
      if (!hay.includes(p.search)) return false;
    }
    if (p.from || p.to) {
      // Compare calendar days in the document timezone, not UTC string slices.
      const day = p.dateField === "crm_created_at" ? r.crm_created_at : (r.starts_at ?? r.ends_at);
      if (!inDayRange(day, p.from, p.to, tz())) return false;
    }
    if (p.currency && String(r.currency ?? "Unknown") !== p.currency) return false;
    if (p.country && String(r.country_code ?? "") !== p.country) return false;
    if (p.owner != null && Number(r.owned_by) !== p.owner) return false;
    if (p.venue != null && Number(r.venue_id) !== p.venue) return false;
    return true;
  });
}

function pageOf(rows: Record<string, unknown>[], req: Request) {
  const p = listParams(req);
  if (p.sort === "upcoming") {
    // ISO UTC strings compare correctly as text; jobs without a date go last.
    const now = new Date().toISOString();
    const key = (r: Record<string, unknown>) => (r.starts_at == null ? null : String(r.starts_at));
    const sorted = [...rows].sort((a, b) => {
      const av = key(a), bv = key(b);
      if (av == null || bv == null) return av == null ? (bv == null ? 0 : 1) : -1;
      const af = av >= now, bf = bv >= now;
      if (af !== bf) return af ? -1 : 1;
      return af ? (av < bv ? -1 : av > bv ? 1 : 0) : (av > bv ? -1 : av < bv ? 1 : 0);
    });
    const start = (p.page - 1) * p.pageSize;
    return {
      items: sorted.slice(start, start + p.pageSize),
      pagination: { page: p.page, pageSize: p.pageSize, total: sorted.length, pages: Math.ceil(sorted.length / p.pageSize) },
    };
  }
  const sorted = [...rows].sort((a, b) => {
    const av = a[p.sort] as string | number | null | undefined;
    const bv = b[p.sort] as string | number | null | undefined;
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    const cmp = typeof av === "number" && typeof bv === "number"
      ? av - bv
      : String(av).localeCompare(String(bv));
    return p.order === "DESC" ? -cmp : cmp;
  });
  const total = sorted.length;
  const start = (p.page - 1) * p.pageSize;
  return {
    items: sorted.slice(start, start + p.pageSize),
    pagination: { page: p.page, pageSize: p.pageSize, total, pages: Math.ceil(total / p.pageSize) },
  };
}

/** Select opportunity columns (no heavy raw payload) plus venue-derived currency. */
const OPP_COLS = `o.id, o.number, o.subject, o.description, o.state, o.state_name,
  o.status, o.status_name, o.member_id, o.member_name, o.project_id, o.project_name,
  o.venue_id, o.venue_name, o.owned_by, o.owner_name, o.starts_at, o.ends_at,
  o.charge_starts_at, o.charge_ends_at, o.setup_starts_at, o.ordered_at,
  o.show_starts_at, o.takedown_starts_at,
  o.charge_total, o.chargeable_days, o.reference, o.is_work_order, o.items_fetched,
  o.tag_list, o.crm_created_at, o.crm_updated_at, o.synced_at,
  json_extract(vm.primary_address, '$.country_name') AS delivery_country,
  json_extract(vm.primary_address, '$.country.code') AS country_code,
  COALESCE(
    NULLIF(json_extract(vm.primary_address, '$.country.currency_code'), ''),
    CASE json_extract(vm.primary_address, '$.country.code')
      WHEN 'AE' THEN 'AED' WHEN 'SA' THEN 'SAR' WHEN 'BH' THEN 'BHD'
      WHEN 'QA' THEN 'QAR' WHEN 'OM' THEN 'OMR' WHEN 'KW' THEN 'KWD'
      WHEN 'JO' THEN 'JOD' WHEN 'EG' THEN 'EGP' WHEN 'IN' THEN 'INR'
      ELSE NULL END
  ) AS currency,
  COALESCE(vm.name, o.venue_name) AS venue
`;
const OPP_FROM = `FROM opportunities o LEFT JOIN members vm ON vm.id = o.venue_id`;
const OPP_QUERY = `SELECT ${OPP_COLS} ${OPP_FROM}`;

/** Visibility is computed once per request and reused by every helper. */
function vis(req: Request): Visibility {
  const cached = (req as Request & { _vis?: Visibility })._vis;
  if (cached) return cached;
  const v = visibilityFor(req.user);
  (req as Request & { _vis?: Visibility })._vis = v;
  return v;
}

// Loading every opportunity takes ~0.6 s and the data only changes during a
// sync, so the rows are cached. Every sync write is logged in `sync_runs`
// (page by page), which makes it a 2 ms change signal; the TTL is a safety net.
const OPP_CACHE_TTL_MS = 5 * 60_000;
// While a long sync is writing page after page, rebuilding on every page made
// each request take ~1 s. During a sync rows are refreshed at most this often;
// the moment the sync ends the key changes and they are rebuilt immediately.
const OPP_CACHE_MIN_AGE_DURING_SYNC_MS = 30_000;
let oppCache: { key: string; at: number; rows: readonly Readonly<Record<string, unknown>>[] } | null = null;
function cachedOpportunityRows(): readonly Readonly<Record<string, unknown>>[] {
  // Only entities that change these rows: the jobs, their venues (country /
  // currency) and line items (items_fetched).
  const s = get<{ n: number; id: number | null; p: number | null; u: number | null; running: number }>(
    `SELECT COUNT(*) n, MAX(id) id, SUM(pages_fetched) p, SUM(records_upserted) u,
            SUM(status = 'running') running
       FROM sync_runs WHERE entity IN ('opportunities', 'members', 'opportunity_items')`,
  );
  const key = `${s?.n}|${s?.id}|${s?.p}|${s?.u}|${s?.running}`;
  const age = oppCache ? Date.now() - oppCache.at : Infinity;
  if (oppCache && oppCache.key === key && age < OPP_CACHE_TTL_MS) return oppCache.rows;
  if (oppCache && isSyncRunning() && (s?.running ?? 0) > 0 && age < OPP_CACHE_MIN_AGE_DURING_SYNC_MS) return oppCache.rows;
  // Frozen: callers share these objects, so they must copy rather than mutate.
  const rows = all<Record<string, unknown>>(OPP_QUERY).map((r) => Object.freeze(r));
  oppCache = { key, at: Date.now(), rows };
  return rows;
}

// The product catalogue (~8.7k rows) took 0.6–2 s per request: each row's
// `raw` payload sits before some display columns, so SQLite walked ~62 MB of
// overflow pages every time. Products and usage only change during a sync,
// so the rows are cached with the same change signal as line items
// (idx_products_display makes the rebuild after a sync cheap too).
const PRODUCT_QUERY = `SELECT p.id, p.name, p.description, p.barcode, p.active, p.allowed_stock_type,
        p.stock_method, p.stock_method_name, p.stock_type_name,
        p.product_group_id, p.replacement_charge, p.weight, p.tag_list, p.icon_url,
        g.name group_name,
        (p.icon_url IS NOT NULL AND p.icon_url <> '') has_icon,
        COALESCE(u.times_used, 0) times_used,
        u.last_used_at,
        COALESCE(u.recent_jobs, 0) recent_jobs
   FROM products p
   LEFT JOIN product_groups g ON g.id = p.product_group_id
   LEFT JOIN product_usage u ON u.product_id = p.id`;
/** Lower-cased search text per cached product row, built once per rebuild. */
let PRODUCT_HAYSTACK = new WeakMap<object, string>();
let productCache: { key: string; at: number; rows: readonly Readonly<Record<string, unknown>>[] } | null = null;
function cachedProductRows(): readonly Readonly<Record<string, unknown>>[] {
  const signal = itemsSignal();
  const age = productCache ? Date.now() - productCache.at : Infinity;
  if (productCache && productCache.key === signal.key && age < OPP_CACHE_TTL_MS) return productCache.rows;
  if (productCache && signal.running && age < OPP_CACHE_MIN_AGE_DURING_SYNC_MS) return productCache.rows;
  const haystack = new WeakMap<object, string>();
  const rows = all<Record<string, unknown>>(PRODUCT_QUERY).map((r) => {
    const row = Object.freeze(r);
    haystack.set(row, [r.name, r.barcode, r.description, r.tag_list, r.group_name].map((v) => String(v ?? "").toLowerCase()).join(" "));
    return row;
  });
  PRODUCT_HAYSTACK = haystack;
  productCache = { key: signal.key, at: Date.now(), rows };
  return rows;
}

/** All opportunities the requesting user may see (state + department scope). */
function allOpportunities(req: Request): Record<string, unknown>[] {
  const v = vis(req);
  const rows = cachedOpportunityRows() as Record<string, unknown>[];
  return v.unrestricted ? [...rows] : rows.filter((r) => v.canSee(r));
}

/** Ids of every opportunity the user may see. */
function visibleIdSet(req: Request): Set<number> {
  const v = vis(req);
  const rows = all<{ id: number; state: number }>("SELECT id, state FROM opportunities");
  return new Set(rows.filter((r) => v.canSee(r)).map((r) => Number(r.id)));
}

/** Line items of one opportunity, with department isolation applied. */
function visibleItems(req: Request, opportunityId: number): Record<string, unknown>[] {
  const v = vis(req);
  return all<Record<string, unknown>>(
    // No `i.raw`: it is the item's full payload as a string and would leak prices.
    `SELECT i.id, i.opportunity_id, i.item_id, i.item_type, i.name, i.transaction_type,
            i.quantity, i.price, i.charge_total, i.starts_at, i.ends_at, i.chargeable_days,
            i.description, i.path, i.is_group, i.is_subtotal, i.is_accessory, i.has_shortage,
            i.product_id, i.product_group_id, i.synced_at,
            p.name product_name, p.product_group_name,
            COALESCE(p.product_group_id, i.product_group_id) effective_group_id
       FROM opportunity_items i LEFT JOIN products p ON p.id = i.product_id
      WHERE i.opportunity_id = ? ORDER BY i.path, i.id`,
    [opportunityId],
  ).filter((it) => v.itemVisible(it, it.effective_group_id));
}

function notFound(res: Response, what = "Resource"): Response {
  return res.status(404).json({ error: `${what} not found` });
}

function asyncRoute(fn: (req: Request, res: Response) => Promise<unknown> | unknown) {
  return (req: Request, res: Response) => {
    Promise.resolve(fn(req, res)).catch((err: unknown) => {
      console.error("[api]", err);
      if (err instanceof ConditionError) {
        res.status(400).json({ error: err.message, path: err.path });
        return;
      }
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    });
  };
}

/** Narrow an evaluation result to the opportunities this user may see. */
function scopeResult<T extends { matchedIds: number[]; newIds: number[]; droppedIds: number[] }>(req: Request, r: T): T {
  if (vis(req).unrestricted) return r;
  const ids = visibleIdSet(req);
  const keep = (list: number[]) => list.filter((id) => ids.has(Number(id)));
  return { ...r, matchedIds: keep(r.matchedIds), newIds: keep(r.newIds), droppedIds: keep(r.droppedIds) };
}

interface NotificationRow {
  id: number; rule_id: number | null; opportunity_id: number | null; opportunity_ids: string | null;
  type: string; title: string; body: string | null; read: number; created_at: string;
}

function opportunityLabel(id: number): string {
  const row = get<{ number: string | null; subject: string | null }>(
    "SELECT number, subject FROM opportunities WHERE id = ?", [id],
  );
  const number = row?.number ? String(row.number) : `#${id}`;
  return row?.subject ? `${number} — ${row.subject}` : number;
}

/**
 * Notifications are written once for everyone, from full data. For a scoped
 * user, rule notifications are reduced to the opportunities they may see and
 * their text is rebuilt; anything that cannot be checked is withheld.
 */
function scopeNotifications(req: Request, rows: NotificationRow[]): Array<Omit<NotificationRow, "opportunity_ids">> {
  const strip = ({ opportunity_ids: _ids, ...rest }: NotificationRow) => rest;
  if (vis(req).unrestricted) return rows.map(strip);
  return scopedNotificationsWithIds(req, rows).map(({ ids: _ids, ...rest }) => rest);
}

/** Up to `limit` jobs (number, subject, start) for a notification's clickable list. */
function notificationJobs(ids: number[], limit = 25): Array<{ id: number; number: string | null; subject: string | null; starts_at: string | null }> {
  const take = ids.slice(0, limit);
  if (!take.length) return [];
  const rows = all<{ id: number; number: string | null; subject: string | null; starts_at: string | null }>(
    `SELECT id, number, subject, starts_at FROM opportunities WHERE id IN (${take.map(() => "?").join(",")})`,
    take,
  );
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  return take.map((id) => byId.get(Number(id))).filter((r): r is NonNullable<typeof r> => r != null);
}

/** Opportunity ids for the "Q012345 — …" / "#123 — …" lines of an old notification body. */
function idsFromNumbers(body: string): number[] {
  const numbers: string[] = [], rawIds: number[] = [];
  for (const line of body.split(/\r?\n/)) {
    const m = /^\s*(#?)([A-Za-z]*\d+)\s+—/.exec(line);
    if (!m) continue;
    if (m[1] === "#") rawIds.push(Number(m[2])); else numbers.push(m[2]);
  }
  if (!numbers.length) return rawIds;
  const found = all<{ id: number; number: string }>(
    `SELECT id, number FROM opportunities WHERE number IN (${numbers.map(() => "?").join(",")})`, numbers);
  const byNumber = new Map(found.map((r) => [String(r.number), Number(r.id)]));
  return [...numbers.map((n) => byNumber.get(n)).filter((x): x is number => x != null), ...rawIds];
}

/** Scoped notifications plus the opportunity ids each one may show to this user. */
function scopedNotificationsWithIds(req: Request, rows: NotificationRow[]): Array<Omit<NotificationRow, "opportunity_ids"> & { ids: number[] }> {
  const parse = (n: NotificationRow): number[] | null => {
    try { return n.opportunity_ids ? (JSON.parse(n.opportunity_ids) as number[]).map(Number) : null; } catch { return null; }
  };
  if (vis(req).unrestricted) {
    return rows.map((n) => {
      const { opportunity_ids: _ids, ...rest } = n;
      const ids = parse(n) ?? (n.opportunity_id != null ? [Number(n.opportunity_id)] : []);
      return { ...rest, ids };
    });
  }
  return scopeRestricted(req, rows);
}

function scopeRestricted(req: Request, rows: NotificationRow[]): Array<Omit<NotificationRow, "opportunity_ids"> & { ids: number[] }> {
  const strip = ({ opportunity_ids: _ids, ...rest }: NotificationRow) => rest;
  const visible = visibleIdSet(req);
  const out: Array<Omit<NotificationRow, "opportunity_ids"> & { ids: number[] }> = [];
  for (const n of rows) {
    if (n.rule_id == null) { out.push({ ...strip(n), ids: [] }); continue; }
    let ids: number[] | null = null;
    try { ids = n.opportunity_ids ? (JSON.parse(n.opportunity_ids) as number[]) : null; } catch { ids = null; }
    if (!ids) continue; // older notification with no id list: cannot be checked
    const seen = ids.filter((id) => visible.has(Number(id))).map(Number);
    if (!seen.length) continue;
    if (seen.length === ids.length) { out.push({ ...strip(n), ids: seen }); continue; }
    const ruleName = get<{ name: string }>("SELECT name FROM monitoring_rules WHERE id = ?", [n.rule_id])?.name ?? "Rule";
    const k = seen.length;
    const title = n.type === "rule_no_longer_matching"
      ? `${ruleName}: ${k} no longer match${k === 1 ? "es" : ""}`
      : `${ruleName}: ${k} new match${k === 1 ? "" : "es"}`;
    out.push({
      ...strip(n),
      opportunity_id: k === 1 ? seen[0] : null,
      title,
      body: seen.slice(0, 20).map(opportunityLabel).join("\n"),
      ids: seen,
    });
  }
  return out;
}

/**
 * Fill the in-memory caches right after start-up, so the first user doesn't
 * wait ~4 s for them: all opportunity rows, and the job set of every custom
 * role's product groups.
 */
export function warmCaches(): void {
  const started = Date.now();
  try {
    cachedOpportunityRows();
    for (const r of all<{ permissions: string }>("SELECT permissions FROM custom_roles")) {
      const groups = parsePermissions(r.permissions)?.productGroupIds;
      if (groups?.length) opportunityIdsForGroups(groups);
    }
    groupValues(); // Sales by product group
    cachedProductRows(); // Product Monitoring
    console.log(`[cache] warmed in ${Date.now() - started} ms`);
  } catch (err) {
    console.warn("[cache] warm-up skipped:", err instanceof Error ? err.message : err);
  }
}

export function createApiRouter(): Router {
  const api = Router();

  // -------------------------------------------------------------------------
  // Meta / health / settings
  // -------------------------------------------------------------------------
  api.get("/meta", (_req, res) =>
    res.json({
      ...publicConfig(),
      timeZone: tz(),
      lastSuccessfulSync: getLastSuccessfulSync(),
      syncRunning: isSyncRunning(),
      windowStart: windowStart().toISOString(),
      lookbackMonths: config.sync.lookbackMonths,
      historyMonths: config.sync.historyMonths,
      historyBackfilledAt: getSetting("history_backfilled_at"),
      // Line items arrive gradually (newest jobs first); product figures are partial until complete.
      itemsCoverage: (() => {
        // From the cached rows: a table scan here cost ~200 ms per call.
        const rows = cachedOpportunityRows();
        return { fetched: rows.filter((r) => Number(r.items_fetched) === 1).length, total: rows.length };
      })(),
      counts: {
        opportunities: cachedOpportunityRows().length,
        products: get<{ n: number }>("SELECT COUNT(*) n FROM products")?.n ?? 0,
        productGroups: get<{ n: number }>("SELECT COUNT(*) n FROM product_groups")?.n ?? 0,
        rules: get<{ n: number }>("SELECT COUNT(*) n FROM monitoring_rules")?.n ?? 0,
        notifications: get<{ n: number }>("SELECT COUNT(*) n FROM notifications")?.n ?? 0,
      },
    }),
  );

  api.get("/settings", (_req, res) =>
    res.json({
      syncIntervalMinutes: config.sync.intervalMinutes,
      timeZone: tz(),
      databasePath: publicConfig().databasePath,
      lastSuccessfulSync: getLastSuccessfulSync(),
      keys: all<{ key: string; value: string; updated_at: string }>(
        "SELECT key, value, updated_at FROM app_settings ORDER BY key",
      ),
    }),
  );

  // Sync interval and timezone come from .env; there is deliberately no
  // endpoint to change them at runtime.

  // Shared option lists for the user-defined filters on the list pages.
  api.get("/filters", (req, res) => {
    // Built from the rows this user can see, so options never reveal
    // countries or owners that exist only in hidden opportunities.
    const visible = allOpportunities(req);
    const countryCounts = new Map<string, { code: string | null; name: string | null; n: number }>();
    const ownerCounts = new Map<number, { id: number; name: string | null; n: number }>();
    for (const r of visible) {
      if (r.venue_id != null) {
        const code = r.country_code == null ? null : String(r.country_code);
        const name = r.delivery_country == null ? null : String(r.delivery_country);
        const key = `${code}|${name}`;
        const c = countryCounts.get(key);
        if (c) c.n++; else countryCounts.set(key, { code, name, n: 1 });
      }
      if (r.owned_by != null) {
        const id = Number(r.owned_by);
        const o = ownerCounts.get(id);
        if (o) o.n++; else ownerCounts.set(id, { id, name: r.owner_name == null ? null : String(r.owner_name), n: 1 });
      }
    }
    const countries = Array.from(countryCounts.values()).sort((a, b) => b.n - a.n);
    const owners = Array.from(ownerCounts.values())
      .sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? ""), undefined, { sensitivity: "base" }));
    const countryMap = new Map<string, { code: string | null; name: string | null; count: number }>();
    for (const c of countries.filter((x) => x.name)) {
      const key = c.code ?? (c.name as string);
      const existing = countryMap.get(key);
      if (existing) existing.count += c.n;
      else countryMap.set(key, { code: c.code, name: c.name, count: c.n });
    }
    res.json({
      states: [
        { value: 2, label: "Quotation" }, { value: 3, label: "Order / Work Order" },
      ],
      countries: Array.from(countryMap.values()).sort((a, b) =>
        String(a.name).localeCompare(String(b.name ?? "")),
      ),
      owners: owners.map((o) => ({ id: o.id, name: o.name ?? `#${o.id}`, count: o.n })),
    });
  });

  // -------------------------------------------------------------------------
  // Synchronisation (local pull from Current RMS)
  // -------------------------------------------------------------------------
  // Both sync endpoints start the run in the background and answer 202 at
  // once; the UI follows progress through GET /sync/status. Holding the HTTP
  // request open for a run that can take minutes or hours caused proxy timeouts.
  api.post("/sync", requireManager, (req, res) => {
    if (isSyncRunning()) {
      res.status(409).json({ error: "A synchronisation is already running." });
      return;
    }
    // Optional ?maxPages=N (1..100) for a quick partial pull. The full sync
    // uses the SYNC_MAX_PAGES setting from .env.
    const maxPages = req.query.maxPages !== undefined
      ? intParam(req.query.maxPages, config.sync.maxPages, 1, 1000)
      : config.sync.maxPages;
    const entities = typeof req.query.entities === "string"
      ? req.query.entities.split(",").filter((e) => ["product_groups", "members", "products", "projects", "opportunities", "opportunity_items", "activities"].includes(e)) as SyncEntity[]
      : undefined;
    if (!startSync({ maxPages, ...(entities ? { entities } : {}) })) {
      res.status(409).json({ error: "A synchronisation is already running." });
      return;
    }
    res.status(202).json({ started: true, mode: "recent" });
  });

  api.post("/sync/backfill", requireManager, (_req, res) => {
    if (!startSync({ mode: "backfill" })) {
      res.status(409).json({ error: "A synchronisation is already running." });
      return;
    }
    res.status(202).json({ started: true, mode: "backfill" });
  });

  api.get("/sync/status", (_req, res) => {
    const rows = all<Record<string, unknown>>(
      `SELECT entity, status, started_at, finished_at, pages_fetched, records_seen,
              records_upserted, total_pages, total_records, duration_ms, error_message
         FROM sync_runs
        WHERE id IN (SELECT MAX(id) FROM sync_runs GROUP BY entity)
        ORDER BY started_at DESC`,
    );
    const runs = rows.map((r) => {
      const pages = Number(r.pages_fetched ?? 0);
      const totalPages = r.total_pages == null ? null : Number(r.total_pages);
      const seen = Number(r.records_seen ?? 0);
      const total = r.total_records == null ? null : Number(r.total_records);
      const percent = totalPages && totalPages > 0
        ? Math.min(100, Math.round((pages / totalPages) * 100))
        : total && total > 0
          ? Math.min(100, Math.round((seen / total) * 100))
          : null;
      return { ...r, percent };
    });
    res.json({ running: isSyncRunning(), runs });
  });

  api.get("/sync/runs", (req, res) => {
    const limit = intParam(req.query.limit, 50, 1, 100_000);
    res.json(all(`SELECT * FROM sync_runs ORDER BY started_at DESC LIMIT ${limit}`));
  });

  api.get("/errors", (req, res) => {
    const limit = intParam(req.query.limit, 50, 1, 100_000);
    res.json(all(`SELECT * FROM api_errors ORDER BY occurred_at DESC LIMIT ${limit}`));
  });

  // -------------------------------------------------------------------------
  // Dashboard
  // -------------------------------------------------------------------------
  api.get("/dashboard", (req, res) => {
    // Optional visual timeframe: today / 7 days / 30 days / 90 days / all,
    // or an explicit from/to pair. Filters the charts AND the KPI cards.
    const scope = typeof req.query.scope === "string" ? req.query.scope : "all";
    const fromRaw = typeof req.query.from === "string" ? req.query.from : null;
    const toRaw = typeof req.query.to === "string" ? req.query.to : null;
    let from: string | null = fromRaw;
    let to: string | null = toRaw;
    if (!fromRaw && !toRaw && scope === "this_year") {
      const year = new Date().getFullYear();
      from = `${year}-01-01`;
      to = `${year}-12-31`;
    } else if (!fromRaw && !toRaw && scope !== "all") {
      const range = resolveDateScope(
        (["today", "tomorrow", "next_7_days", "next_30_days", "this_month", "this_week", "next_week"].includes(scope)
          ? scope : "next_30_days") as Parameters<typeof resolveDateScope>[0],
        tz(),
      );
      from = range.from; to = range.to;
    }
    let rows = allOpportunities(req);
    rows = rows.filter((r) => inDayRange(r.starts_at, from, to, tz()));
    // Status (Open/Provisional/...) is not maintained reliably in Current RMS, so
    // nothing here depends on it: jobs are split by state only (Order vs Quotation).
    const workOrders = rows.filter((r) => Number(r.is_work_order) === 1);
    const quotations = rows.filter((r) => Number(r.state) === 2);
    // Jobs are priced in their country's currency (AED, SAR, QAR, ...), so
    // values are only ever added up within one currency.
    const sumByCurrency = (list: Record<string, unknown>[]) => {
      const totals = new Map<string, number>();
      for (const r of list) {
        const amount = Number(r.charge_total) || 0;
        if (!amount) continue;
        const cur = r.currency ? String(r.currency) : "Unknown";
        totals.set(cur, (totals.get(cur) ?? 0) + amount);
      }
      return Array.from(totals.entries())
        .map(([currency, total]) => ({ currency, total: Math.round(total * 100) / 100 }))
        .sort((a, b) => b.total - a.total);
    };
    // Line items are fetched gradually (newest first), so product-based figures
    // are partial until every job has its items. The UI shows this coverage.
    const itemsFetched = rows.filter((r) => Number(r.items_fetched) === 1).length;

    const byState: Record<string, number> = {};
    const byCountry: Record<string, number> = {};
    const byMonth: Record<string, number> = {};
    for (const r of rows) {
      const s = String(r.state_name ?? `State ${r.state ?? "?"}`);
      byState[s] = (byState[s] ?? 0) + 1;
      const country = String(r.delivery_country ?? "").trim();
      if (country) byCountry[country] = (byCountry[country] ?? 0) + 1;
      const d = parseInstant(r.starts_at);
      if (d) {
        const k = bucketKey(d, "month", tz());
        byMonth[k] = (byMonth[k] ?? 0) + 1;
      }
    }

    const upcoming = rows.filter((r) => {
      const d = parseInstant(r.starts_at);
      return d != null && d.getTime() >= Date.now();
    });

    res.json({
      range: { scope, from, to },
      kpis: {
        totalOpportunities: rows.length,
        workOrders: workOrders.length,
        quotations: quotations.length,
        upcomingCount: upcoming.length,
        valueByCurrency: { orders: sumByCurrency(workOrders), quotations: sumByCurrency(quotations) },
        itemsCoverage: { fetched: itemsFetched, total: rows.length },
        lastSuccessfulSync: getLastSuccessfulSync(),
      },
      charts: {
        byState: Object.entries(byState).map(([name, count]) => ({ name, count })),
        byCountry: Object.entries(byCountry).sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })),
        byMonth: Object.entries(byMonth).sort().map(([name, count]) => ({ name, count })),
      },
      upcoming: pageOf(filterRows(upcoming, req), req).items,
    });
  });

  // -------------------------------------------------------------------------
  // Opportunities / Work Orders / Upcoming
  // -------------------------------------------------------------------------
  api.get("/opportunities", (req, res) => res.json(pageOf(filterRows(allOpportunities(req), req), req)));

  api.get("/opportunities/:id", (req, res) => {
    const id = Number(req.params.id);
    // Explicit columns only: `raw` is the full Current RMS payload as a JSON
    // *string*, which price hiding cannot see inside (it would leak charges).
    const opp = get<Record<string, unknown>>(
      `SELECT ${OPP_COLS}, o.deliver_starts_at, o.collect_starts_at, o.quote_invalid_at
         ${OPP_FROM} WHERE o.id = ?`,
      [id],
    );
    if (!opp || !vis(req).canSee(opp)) return notFound(res, "Opportunity");
    const items = visibleItems(req, id);
    // The flat item list is not sent: every view uses the grouped tree, and
    // sending both doubled the payload (775 KB for an 849-line job).
    res.json({
      opportunity: opp,
      itemCount: items.length,
      itemsFetched: Number(opp.items_fetched) === 1,
      groups: buildItemTree(items as unknown as Parameters<typeof buildItemTree>[0]),
    });
  });

  // Gantt / schedule: work orders whose [starts_at, ends_at] overlaps the window.
  // `from`/`to` are calendar days in the operating timezone; the response gives
  // the window as exact instants so the client can position bars precisely.
  api.get("/gantt", (req, res) => {
    const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
    const zone = tz();
    const today = todayInZone(zone);
    const from = isDay(req.query.from) ? req.query.from : today;
    let to = isDay(req.query.to) ? req.query.to : addDays(from, 30);
    if (to < from) to = from;
    // Guard against accidental multi-year requests (a year view is 366 days).
    if (addDays(from, 400) < to) to = addDays(from, 400);
    const startAt = startOfDay(from, zone).toISOString();
    const endAt = startOfDay(addDays(to, 1), zone).toISOString(); // exclusive
    const items = allOpportunities(req)
      .filter((r) => Number(r.is_work_order) === 1 && r.starts_at && r.ends_at
        && String(r.starts_at) < endAt && String(r.ends_at) > startAt)
      .sort((a, b) => String(a.starts_at).localeCompare(String(b.starts_at))
        || String(a.ends_at).localeCompare(String(b.ends_at)))
      .slice(0, 5000)
      .map((r) => ({
        id: r.id, number: r.number, subject: r.subject, member_name: r.member_name,
        owner_name: r.owner_name, delivery_country: r.delivery_country, venue: r.venue,
        starts_at: r.starts_at, ends_at: r.ends_at,
        show_starts_at: r.show_starts_at, takedown_starts_at: r.takedown_starts_at,
      }));
    res.json({ from, to, startAt, endAt, today, now: new Date().toISOString(), timeZone: zone, items });
  });

  api.get("/work-orders", (req, res) => {
    const rows = allOpportunities(req).filter((r) => Number(r.is_work_order) === 1);
    res.json(pageOf(filterRows(rows, req), req));
  });

  api.get("/upcoming", (req, res) => {
    const scopeRaw = typeof req.query.scope === "string" ? req.query.scope : "next_30_days";
    const range = resolveDateScope(
      (["today", "tomorrow", "next_7_days", "next_30_days", "this_month", "this_week", "next_week"].includes(scopeRaw)
        ? scopeRaw
        : "next_30_days") as Parameters<typeof resolveDateScope>[0],
      tz(),
    );
    const includeQuotations = req.query.includeQuotations === "true";
    let rows = allOpportunities(req).filter((r) =>
      // State only: status is not reliable enough to exclude jobs on.
      (includeQuotations ? [2, 3] : [3]).includes(Number(r.state)),
    );
    const from = range.from;
    const to = range.to;
    rows = rows.filter((r) => inDayRange(r.starts_at, from, to, tz()));
    rows.sort((a, b) => String(a.starts_at ?? "9999").localeCompare(String(b.starts_at ?? "9999")));
    res.json({ scope: scopeRaw, range, includeQuotations, ...pageOf(filterRows(rows, req), req) });
  });

  // -------------------------------------------------------------------------
  // Products & product groups
  // -------------------------------------------------------------------------
  api.get("/products", (req, res) => {
    const search = String(req.query.q ?? "").toLowerCase();
    const groupId = req.query.group ? Number(req.query.group) : null;
    const stockMethod = req.query.stockMethod ? String(req.query.stockMethod) : null;
    const stockType = req.query.stockType ? String(req.query.stockType) : null;
    const usage = typeof req.query.usage === "string" ? req.query.usage : "";
    const includeInactive = req.query.includeInactive === "true";
    const customField = typeof req.query.field === "string" ? req.query.field : "";
    const customValue = String(req.query.value ?? "").toLowerCase();
    const allowedFields = ["name", "barcode", "description", "tag_list", "group_name"];
    const allowedGroupSet = vis(req).groups;

    // Cached catalogue (see cachedProductRows); filters run on the copy.
    const rows = cachedProductRows().filter((r) => {
      if (!includeInactive && Number(r.active) !== 1) return false;
      if (groupId != null && Number(r.product_group_id) !== groupId) return false;
      if (allowedGroupSet && !allowedGroupSet.has(Number(r.product_group_id))) return false;
      if (stockMethod && String(r.stock_method) !== stockMethod) return false;
      if (stockType && String(r.allowed_stock_type) !== stockType) return false;
      if (usage === "used" && Number(r.times_used) === 0) return false;
      if (usage === "unused" && Number(r.times_used) > 0) return false;
      if (search && !PRODUCT_HAYSTACK.get(r)?.includes(search)) return false;
      if (customField && customValue && allowedFields.includes(customField) &&
          !String(r[customField] ?? "").toLowerCase().includes(customValue)) return false;
      return true;
    });
    res.json(pageOf(rows, req));
  });

  /**
   * Product image proxy with local cache. Current RMS returns short-lived
   * signed S3 URLs; we fetch once and keep the bytes locally so images keep
   * working after the signature expires.
   */
  api.get("/products/:id/image", asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    const product = get<{ icon_url: string | null; name: string | null; product_group_id: number | null }>(
      "SELECT icon_url, name, product_group_id FROM products WHERE id = ?", [id],
    );
    if (!product || !product.icon_url) { res.status(404).end(); return; }
    const groups = vis(req).groups;
    if (groups && !groups.has(Number(product.product_group_id))) { res.status(404).end(); return; }
    const dir = path.join(path.dirname(config.databasePath), "icons");
    fs.mkdirSync(dir, { recursive: true });
    const ext = path.extname(new URL(product.icon_url).pathname).toLowerCase();
    const safeExt = [".png", ".jpg", ".jpeg", ".gif", ".webp"].includes(ext) ? ext : ".png";
    const file = path.join(dir, `${id}${safeExt}`);
    if (!fs.existsSync(file)) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10_000);
      try {
        const response = await fetch(product.icon_url, { signal: controller.signal });
        if (!response.ok) { res.status(502).end(); return; }
        fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()));
      } catch {
        res.status(502).end();
        return;
      } finally { clearTimeout(timer); }
    }
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.type(safeExt === ".png" ? "image/png" : safeExt === ".gif" ? "image/gif"
      : safeExt === ".webp" ? "image/webp" : "image/jpeg");
    res.sendFile(file);
  }));

  /** Which jobs actually use a product — the reason product monitoring exists. */
  api.get("/products/:id/jobs", (req, res) => {
    const v = vis(req);
    const productId = Number(req.params.id);
    const product = get<{ product_group_id: number | null }>("SELECT product_group_id FROM products WHERE id = ?", [productId]);
    if (!product || (v.groups && !v.groups.has(Number(product.product_group_id)))) return notFound(res, "Product");
    const from = typeof req.query.from === "string" ? req.query.from : null;
    const to = typeof req.query.to === "string" ? req.query.to : null;
    const countries = typeof req.query.country === "string" ? [req.query.country]
      : Array.isArray(req.query.country) ? req.query.country.map(String) : [];
    let rows = all<Record<string, unknown>>(
      `SELECT o.id, o.state, o.number, o.subject, o.starts_at, o.ends_at,
              o.state_name, o.status_name, o.owner_name, o.project_name, o.member_name,
              json_extract(vm.primary_address, '$.country_name') delivery_country,
              SUM(i.quantity) quantity
         FROM opportunity_items i
         JOIN opportunities o ON o.id = i.opportunity_id
         LEFT JOIN members vm ON vm.id = o.venue_id
        WHERE i.product_id = ?
        GROUP BY o.id ORDER BY o.starts_at DESC`,
      [productId],
    );
    // Scope and filter first, then cap — capping first silently dropped
    // matching jobs whenever a date or country filter was applied.
    rows = rows.filter((r) => v.canSee(r) && inDayRange(r.starts_at, from, to, tz()));
    if (countries.length) rows = rows.filter((r) => countries.includes(String(r.delivery_country ?? "")));
    res.json(rows.slice(0, 500));
  });

  api.get("/product-groups", (req, res) => {
    const allowedGroupSet = vis(req).groups;
    const rows = all<Record<string, unknown>>(
      `SELECT g.*,
              (SELECT COUNT(*) FROM products p WHERE p.product_group_id = g.id) product_count,
              (SELECT COUNT(*) FROM opportunity_items i WHERE i.product_group_id = g.id) item_count
         FROM product_groups g ORDER BY g.name COLLATE NOCASE`,
    ).filter((r) => allowedGroupSet === null || allowedGroupSet.has(Number(r.id)));
    res.json(rows);
  });

  // -------------------------------------------------------------------------
  // Monitoring rules
  // -------------------------------------------------------------------------
  api.get("/rules", (_req, res) => res.json(listRules()));

  api.post("/rules", requireManager, (req, res) => {
    const rule = createRule(req.body as Parameters<typeof createRule>[0]);
    res.status(201).json(rule);
  });

  api.get("/rules/:id", (req, res) => {
    const rule = getRule(Number(req.params.id));
    if (!rule) return notFound(res, "Rule");
    res.json(rule);
  });

  api.put("/rules/:id", requireManager, (req, res) => {
    res.json(updateRule(Number(req.params.id), req.body as Parameters<typeof updateRule>[1]));
  });

  api.delete("/rules/:id", requireManager, (req, res) => {
    res.json({ deleted: deleteRule(Number(req.params.id)) });
  });

  // Rules are always evaluated against the FULL local dataset, so the stored
  // match set and the notifications it raises never depend on who clicked.
  // What a user gets back is then narrowed to what they may see.
  api.post("/rules/:id/evaluate", requireManager, asyncRoute(async (req, res) => {
    const result = evaluateRuleById(Number(req.params.id), { timeZone: tz(), now: new Date() });
    if (!result) return notFound(res, "Rule");
    res.json(scopeResult(req, result));
  }));

  api.post("/rules/evaluate-all", requireManager, asyncRoute(async (req, res) => {
    res.json(evaluateAllRulesFresh({ timeZone: tz(), now: new Date() }).map((r) => scopeResult(req, r)));
  }));

  api.get("/rules/:id/matches", (req, res) => {
    const matches = listRuleMatches(Number(req.params.id));
    if (vis(req).unrestricted) { res.json(matches); return; }
    const ids = visibleIdSet(req);
    res.json(matches.filter((m) => ids.has(Number(m.opportunity_id))));
  });

  /**
   * Rule results with the product detail a person actually wants: each match
   * is an opportunity whose items are nested under Title groups and rolled up
   * by Product Group. Pagination keeps a 500-match rule usable.
   */
  api.get("/rules/:id/matches/detail", (req, res) => {
    const ruleId = Number(req.params.id);
    const page = intParam(req.query.page, 1, 1, 100_000);
    const pageSize = intParam(req.query.pageSize, 25, 1, 100_000);
    const scope = typeof req.query.scope === "string" ? req.query.scope : "all";
    const fromRaw = typeof req.query.from === "string" ? req.query.from : null;
    const toRaw = typeof req.query.to === "string" ? req.query.to : null;
    let from = fromRaw, to = toRaw;
    if (!from && !to && scope === "this_year") {
      const year = new Date().getFullYear();
      from = `${year}-01-01`; to = `${year}-12-31`;
    } else if (!from && !to && scope !== "all") {
      const range = resolveDateScope(
        (["today", "tomorrow", "next_7_days", "next_30_days", "this_month", "this_week", "next_week"].includes(scope) ? scope : "next_30_days") as Parameters<typeof resolveDateScope>[0],
        tz(),
      );
      from = range.from; to = range.to;
    }
    const v = vis(req);
    const oppRows = new Map(
      all<{ id: number; state: number | null; starts_at: string | null }>("SELECT id, state, starts_at FROM opportunities")
        .map((r) => [Number(r.id), r] as const),
    );
    const matches = listRuleMatches(ruleId).filter((m) => {
      const row = oppRows.get(Number(m.opportunity_id));
      if (!row || !v.canSee(row)) return false;
      return inDayRange(row.starts_at, from, to, tz());
    });
    const slice = matches.slice((page - 1) * pageSize, page * pageSize);
    const results = slice.map((m) => {
      const opp = get<Record<string, unknown>>(`${OPP_QUERY} WHERE o.id = ?`, [m.opportunity_id]);
      if (!opp) return null;
      const items = visibleItems(req, Number(m.opportunity_id));
      return {
        opportunity: opp,
        firstSeenAt: m.first_seen_at,
        itemsFetched: Number(opp.items_fetched) === 1,
        groups: buildItemTree(items as unknown as Parameters<typeof buildItemTree>[0]),
      };
    }).filter(Boolean);
    res.json({
      results,
      pagination: { page, pageSize, total: matches.length, pages: Math.ceil(matches.length / pageSize) },
    });
  });

  api.get("/rules/:id/preview", requireManager, asyncRoute(async (req, res) => {
    const rule = getRule(Number(req.params.id));
    if (!rule) return notFound(res, "Rule");
    const dataset = loadDataset({ timeZone: tz(), now: new Date() });
    res.json(scopeResult(req, evaluateRule(rule, dataset, { persist: false })));
  }));

  // -------------------------------------------------------------------------
  // Notifications
  // -------------------------------------------------------------------------
  api.get("/notifications", (req, res) => {
    const limit = intParam(req.query.limit, 100, 1, 10_000);
    const v = vis(req);
    // Restricted users lose some rows to scoping, so read further back.
    const fetch = v.unrestricted ? limit : Math.min(limit * 5, 50_000);
    const rows = all<NotificationRow>(`SELECT * FROM notifications ORDER BY created_at DESC LIMIT ${fetch}`);
    // Each notification carries its (scoped) jobs so the UI can link to them.
    res.json(scopedNotificationsWithIds(req, rows).slice(0, limit).map(({ ids, ...n }) => {
      // Notifications written before ids were stored only have "Q012345 — subject"
      // lines; resolve those numbers so they are clickable too. (Restricted users
      // never reach this: notices without ids are withheld from them.)
      const resolved = ids.length || !n.body ? ids : idsFromNumbers(n.body);
      return { ...n, jobCount: resolved.length, jobs: notificationJobs(resolved) };
    }));
  });

  // Sidebar badge. "No longer matching" notices are informational and not counted.
  api.get("/notifications/unread-count", (req, res) => {
    if (vis(req).unrestricted) {
      res.json({ unread: get<{ n: number }>(
        "SELECT COUNT(*) n FROM notifications WHERE read = 0 AND type != 'rule_no_longer_matching'")?.n ?? 0 });
      return;
    }
    const unread = scopeNotifications(req, all<NotificationRow>(
      "SELECT * FROM notifications WHERE read = 0 AND type != 'rule_no_longer_matching'"));
    res.json({ unread: unread.length });
  });

  api.post("/notifications/:id/read", (req, res) => {
    const id = Number(req.params.id);
    const row = get<NotificationRow>("SELECT * FROM notifications WHERE id = ?", [id]);
    if (!row || scopeNotifications(req, [row]).length === 0) return notFound(res, "Notification");
    const changes = run("UPDATE notifications SET read = 1 WHERE id = ?", [id]).changes;
    res.json({ updated: changes });
  });

  api.post("/notifications/read-all", (req, res) => {
    if (vis(req).unrestricted) {
      res.json({ updated: run("UPDATE notifications SET read = 1 WHERE read = 0").changes });
      return;
    }
    const unread = scopeNotifications(req, all<NotificationRow>("SELECT * FROM notifications WHERE read = 0"));
    let updated = 0;
    for (const n of unread) updated += run("UPDATE notifications SET read = 1 WHERE id = ?", [n.id]).changes;
    res.json({ updated });
  });

  // Notifications are shared, so only managers may delete them for everyone.
  api.delete("/notifications/:id", requireManager, (req, res) => {
    res.json({ deleted: run("DELETE FROM notifications WHERE id = ?", [Number(req.params.id)]).changes > 0 });
  });

  registerSalesRoutes(api, { allOpportunities, vis, tz });

  return api;
}
