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
import { all, get, run, getSetting, setSetting } from "../db/index.js";
import { config, publicConfig } from "../config.js";
import { runSync, getLastSuccessfulSync, isSyncRunning } from "../sync/engine.js";
import type { SyncEntity } from "../crm/types.js";
import { scopeRows, allowedStates, allowedProductGroups, requireManager, isSuperAdmin, type User } from "../auth/index.js";
import { resolveTimeZone, bucketKey, parseInstant, resolveDateScope } from "../domain/duration.js";
import { inDayRange, dayKey } from "../domain/display.js";
import { buildItemTree } from "../domain/itemTree.js";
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

/** Safe scalar sort columns for the opportunities list. */
const SORT_COLUMNS = new Set([
  "id", "number", "subject", "state", "status", "starts_at", "ends_at",
  "charge_total", "member_name", "project_name", "crm_updated_at", "duration_minutes",
  // product catalogue columns
  "name", "barcode", "description", "active", "stock_method", "allowed_stock_type",
  "product_group_id", "replacement_charge", "weight", "tag_list", "times_used", "recent_jobs",
]);

interface ListQuery {
  page?: unknown; pageSize?: unknown; sort?: unknown; order?: unknown;
  q?: unknown; state?: unknown; status?: unknown; scope?: unknown;
  workOrdersOnly?: unknown; from?: unknown; to?: unknown;
  country?: unknown; owner?: unknown; venue?: unknown;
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
    sort: typeof q.sort === "string" && SORT_COLUMNS.has(q.sort) ? q.sort : "starts_at",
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
  };
}

/** Apply the common list filters to an in-memory row set. */
function filterRows(rows: Record<string, unknown>[], req: Request): Record<string, unknown>[] {
  const p = listParams(req);
  return rows.filter((r) => {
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
      if (!inDayRange(r.starts_at ?? r.ends_at, p.from, p.to, tz())) return false;
    }
    if (p.country && String(r.country_code ?? "") !== p.country) return false;
    if (p.owner != null && Number(r.owned_by) !== p.owner) return false;
    if (p.venue != null && Number(r.venue_id) !== p.venue) return false;
    return true;
  });
}

function pageOf(rows: Record<string, unknown>[], req: Request) {
  const p = listParams(req);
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

function allOpportunities(req?: Request): Record<string, unknown>[] {
  const rows = all<Record<string, unknown>>(OPP_QUERY);
  const scoped = req ? scopeRows(rows, req.user) : rows;
  if (!req) return scoped;
  const groups = allowedProductGroups(req.user);
  if (groups === null) return scoped;
  if (groups.length === 0) return [];
  const allowedIds = new Set<number>();
  for (const i of all<{ opportunity_id: number }>(
    `SELECT DISTINCT i.opportunity_id AS opportunity_id
       FROM opportunity_items i
       JOIN products p ON p.id = i.product_id
      WHERE i.item_type = 'Product'
        AND (p.product_group_id IS NULL OR p.product_group_id IN (${groups.map(() => "?").join(",")}))`,
    groups,
  )) {
    if (i.opportunity_id != null) allowedIds.add(Number(i.opportunity_id));
  }
  if (allowedIds.size === 0) return [];
  const hasAny = new Set<number>();
  for (const i of all<{ opportunity_id: number }>(
    `SELECT DISTINCT opportunity_id AS opportunity_id FROM opportunity_items WHERE item_type = 'Product'`,
  )) {
    if (i.opportunity_id != null) hasAny.add(Number(i.opportunity_id));
  }
  return scoped.filter((r) => !hasAny.has(Number(r.id)) || allowedIds.has(Number(r.id)));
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
      counts: {
        opportunities: get<{ n: number }>("SELECT COUNT(*) n FROM opportunities")?.n ?? 0,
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

  api.put("/settings", (req, res) => {
    const body = req.body as Record<string, unknown>;
    for (const key of ["syncIntervalMinutes", "timeZone"] as const) {
      if (body[key] !== undefined) setSetting(key, String(body[key]));
    }
    res.json({ ok: true });
  });

  // Shared option lists for the user-defined filters on the list pages.
  api.get("/filters", (req, res) => {
    const allowedStatesList = allowedStates(req.user);
    const groups = allowedProductGroups(req.user);
    const allowedGroupSet = groups === null ? null : new Set(groups);
    const statePlaceholders = allowedStatesList.length ? allowedStatesList.map(() => "?").join(",") : "NULL";
    const groupPlaceholders = groups === null || groups.length === 0 ? null : groups.map(() => "?").join(",");
    const groupInList = groups && groups.length > 0
      ? ` AND o.id IN (SELECT DISTINCT i.opportunity_id FROM opportunity_items i JOIN products p ON p.id = i.product_id WHERE i.item_type = 'Product' AND (p.product_group_id IS NULL OR p.product_group_id IN (${groups.map(() => "?").join(",")})))`
      : "";
    const countries = all<{ code: string | null; name: string | null; n: number }>(
      `SELECT json_extract(m.primary_address, '$.country.code') code,
              json_extract(m.primary_address, '$.country_name') name,
              COUNT(*) n
         FROM opportunities o JOIN members m ON m.id = o.venue_id
        WHERE o.venue_id IS NOT NULL
          AND o.state IN (${statePlaceholders})
          ${groupInList}
        GROUP BY code, name ORDER BY n DESC`,
      groupPlaceholders ? [...allowedStatesList, ...groups!] : allowedStatesList,
    );
    const owners = all<{ id: number; name: string | null; n: number }>(
      `SELECT owned_by id, owner_name name, COUNT(*) n FROM opportunities
        WHERE owned_by IS NOT NULL GROUP BY owned_by, owner_name ORDER BY owner_name COLLATE NOCASE`,
    );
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
      statuses: [
        { value: 0, label: "Open" }, { value: 1, label: "Provisional" },
        { value: 5, label: "Reserved" }, { value: 20, label: "Active" },
        { value: 40, label: "Completed" }, { value: 50, label: "Cancelled" },
        { value: 60, label: "Lost" }, { value: 70, label: "Dead" }, { value: 80, label: "Postponed" },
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
  api.post("/sync", requireManager, asyncRoute(async (req, res) => {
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
    const result = await runSync({ maxPages, ...(entities ? { entities } : {}) });
    res.json(result);
  }));

  api.post("/sync/backfill", requireManager, asyncRoute(async (_req, res) => {
    if (isSyncRunning()) {
      res.status(409).json({ error: "A synchronisation is already running." });
      return;
    }
    const result = await runSync({ mode: "backfill", maxPages: config.sync.maxPages });
    res.json(result);
  }));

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
    const workOrders = rows.filter((r) => Number(r.is_work_order) === 1);
    const active = rows.filter((r) => ![40, 50, 60, 70].includes(Number(r.status)));
    const totalValue = active.reduce((s, r) => s + (Number(r.charge_total) || 0), 0);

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

    const durationKnown = rows.filter((r) => r.duration_minutes != null);
    const avgDuration = durationKnown.length
      ? durationKnown.reduce((s, r) => s + Number(r.duration_minutes), 0) / durationKnown.length
      : null;

    res.json({
      range: { scope, from, to },
      kpis: {
        totalOpportunities: rows.length,
        activeOpportunities: active.length,
        workOrders: workOrders.length,
        upcomingCount: upcoming.length,
        totalActiveValue: Math.round(totalValue * 100) / 100,
        averageDurationMinutes: avgDuration == null ? null : Math.round(avgDuration * 100) / 100,
        durationUnavailable: rows.length - durationKnown.length,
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
    const opp = get<Record<string, unknown>>(`SELECT * FROM opportunities WHERE id = ?`, [id]);
    if (!opp || !allowedStates(req.user).includes(Number(opp.state))) return notFound(res, "Opportunity");
    const items = all<Record<string, unknown>>(
      `SELECT i.*, p.name product_name, p.product_group_name
         FROM opportunity_items i LEFT JOIN products p ON p.id = i.product_id
        WHERE i.opportunity_id = ? ORDER BY i.path, i.id`,
      [id],
    ).filter((it) => {
      const groups = allowedProductGroups(req.user);
      if (groups === null) return true;
      if (it.item_type !== "Product" || it.product_id == null) return true;
      const allowedSet = new Set(groups);
      return allowedSet.has(Number(it.product_group_id ?? -1)) || Number(it.product_group_id ?? -1) < 0;
    });
    res.json({
      opportunity: opp,
      items,
      itemsFetched: Number(opp.items_fetched) === 1,
      groups: buildItemTree(items as unknown as Parameters<typeof buildItemTree>[0]),
    });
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
      (includeQuotations ? [2, 3] : [3]).includes(Number(r.state)) && ![50, 60].includes(Number(r.status)),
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
    const allowedGroupSet = allowedProductGroups(req.user) === null
      ? null
      : new Set(allowedProductGroups(req.user) ?? []);

    // Usage is pre-aggregated in product_usage at sync time. Selecting only
    // display columns (not the raw JSON payload) keeps this page fast.
    const rows = all<Record<string, unknown>>(
      `SELECT p.id, p.name, p.description, p.barcode, p.active, p.allowed_stock_type,
              p.stock_method, p.stock_method_name, p.stock_type_name,
              p.product_group_id, p.replacement_charge, p.weight, p.tag_list, p.icon_url,
              g.name group_name,
              (p.icon_url IS NOT NULL AND p.icon_url <> '') has_icon,
              COALESCE(u.times_used, 0) times_used,
              u.last_used_at,
              COALESCE(u.recent_jobs, 0) recent_jobs
         FROM products p
         LEFT JOIN product_groups g ON g.id = p.product_group_id
         LEFT JOIN product_usage u ON u.product_id = p.id`,
    ).filter((r) => {
      if (!includeInactive && Number(r.active) !== 1) return false;
      if (groupId != null && Number(r.product_group_id) !== groupId) return false;
      if (allowedGroupSet && allowedGroupSet.size > 0 && !allowedGroupSet.has(Number(r.product_group_id))) return false;
      if (stockMethod && String(r.stock_method) !== stockMethod) return false;
      if (stockType && String(r.allowed_stock_type) !== stockType) return false;
      if (usage === "used" && Number(r.times_used) === 0) return false;
      if (usage === "unused" && Number(r.times_used) > 0) return false;
      if (search) {
        const haystack = [r.name, r.barcode, r.description, r.tag_list, r.group_name]
          .map((v) => String(v ?? "").toLowerCase()).join(" ");
        if (!haystack.includes(search)) return false;
      }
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
    const product = get<{ icon_url: string | null; name: string | null }>(
      "SELECT icon_url, name FROM products WHERE id = ?", [id],
    );
    if (!product || !product.icon_url) { res.status(404).end(); return; }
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
    const allowed = new Set(allowedStates(req.user));
    const from = typeof req.query.from === "string" ? req.query.from : null;
    const to = typeof req.query.to === "string" ? req.query.to : null;
    const countries = typeof req.query.country === "string" ? [req.query.country]
      : Array.isArray(req.query.country) ? req.query.country.map(String) : [];
    const groups = allowedProductGroups(req.user);
    const groupPlaceholders = groups && groups.length > 0
      ? ` AND (COALESCE(i.product_group_id, pp.product_group_id) IS NULL OR COALESCE(i.product_group_id, pp.product_group_id) IN (${groups.map(() => "?").join(",")}))`
      : "";
    let rows = all<Record<string, unknown>>(
      `SELECT o.id, o.number, o.subject, o.starts_at, o.ends_at,
              o.state_name, o.status_name, o.owner_name, o.project_name, o.member_name,
              json_extract(vm.primary_address, '$.country_name') delivery_country,
              SUM(i.quantity) quantity
         FROM opportunity_items i
         JOIN opportunities o ON o.id = i.opportunity_id
         LEFT JOIN members vm ON vm.id = o.venue_id
         LEFT JOIN products pp ON pp.id = i.product_id
        WHERE i.product_id = ?${groupPlaceholders}
        GROUP BY o.id ORDER BY o.starts_at DESC LIMIT 500`,
      groups && groups.length > 0 ? [Number(req.params.id), ...groups] : [Number(req.params.id)],
    );
    rows = rows.filter((r) => inDayRange(r.starts_at, from, to, tz()));
    if (countries.length) rows = rows.filter((r) => countries.includes(String(r.delivery_country ?? "")));
    const scoped = !isSuperAdmin(req.user)
      ? rows.filter((j) => allowed.has(Number(get<{ state: number }>("SELECT state FROM opportunities WHERE id = ?", [j.id])?.state)))
      : rows;
    res.json(scoped);
  });

  api.get("/product-groups", (req, res) => {
    const groups = allowedProductGroups(req.user);
    const allowedGroupSet = groups === null ? null : new Set(groups);
    const rows = all<Record<string, unknown>>(
      `SELECT g.*,
              (SELECT COUNT(*) FROM products p WHERE p.product_group_id = g.id) product_count,
              (SELECT COUNT(*) FROM opportunity_items i WHERE i.product_group_id = g.id) item_count
         FROM product_groups g ORDER BY g.name COLLATE NOCASE`,
    ).filter((r) => allowedGroupSet === null || allowedGroupSet.size === 0 || allowedGroupSet.has(Number(r.id)));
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

  api.post("/rules/:id/evaluate", asyncRoute(async (req, res) => {
    const result = evaluateRuleById(Number(req.params.id), {
      timeZone: tz(), now: new Date(), allowedStates: allowedStates(req.user),
      allowedProductGroups: allowedProductGroups(req.user),
    });
    if (!result) return notFound(res, "Rule");
    res.json(result);
  }));

  api.post("/rules/evaluate-all", asyncRoute(async (req, res) => {
    res.json(evaluateAllRulesFresh({
      timeZone: tz(), now: new Date(), allowedStates: allowedStates(req.user),
      allowedProductGroups: allowedProductGroups(req.user),
    }));
  }));

  api.get("/rules/:id/matches", (req, res) => {
    res.json(listRuleMatches(Number(req.params.id)));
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
    const allowed = new Set(allowedStates(req.user));
    const matches = listRuleMatches(ruleId).filter((m) => {
      const row = get<{ state: number | null; starts_at: string | null }>(
        "SELECT state, starts_at FROM opportunities WHERE id = ?", [m.opportunity_id],
      );
      if (!row || !allowed.has(Number(row.state))) return false;
      return inDayRange(row.starts_at, from, to, tz());
    });
    const slice = matches.slice((page - 1) * pageSize, page * pageSize);
    const results = slice.map((m) => {
      const opp = get<Record<string, unknown>>(`${OPP_QUERY} WHERE o.id = ?`, [m.opportunity_id]);
      if (!opp) return null;
      const items = all<Record<string, unknown>>(
        `SELECT i.*, p.name product_name, p.product_group_name
           FROM opportunity_items i LEFT JOIN products p ON p.id = i.product_id
          WHERE i.opportunity_id = ? ORDER BY i.path, i.id`,
        [m.opportunity_id],
      );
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

  api.get("/rules/:id/preview", asyncRoute(async (req, res) => {
    const rule = getRule(Number(req.params.id));
    if (!rule) return notFound(res, "Rule");
    const dataset = loadDataset({ timeZone: tz(), now: new Date() });
    res.json(evaluateRule(rule, dataset, { persist: false }));
  }));

  // -------------------------------------------------------------------------
  // Notifications
  // -------------------------------------------------------------------------
  api.get("/notifications", (req, res) => {
    const limit = intParam(req.query.limit, 100, 1, 100_000);
    res.json(all(`SELECT * FROM notifications ORDER BY created_at DESC LIMIT ${limit}`));
  });

  api.post("/notifications/:id/read", (req, res) => {
    const changes = run("UPDATE notifications SET read = 1 WHERE id = ?", [Number(req.params.id)]).changes;
    res.json({ updated: changes });
  });

  api.post("/notifications/read-all", (_req, res) => {
    const changes = run("UPDATE notifications SET read = 1 WHERE read = 0").changes;
    res.json({ updated: changes });
  });

  api.delete("/notifications/:id", (req, res) => {
    res.json({ deleted: run("DELETE FROM notifications WHERE id = ?", [Number(req.params.id)]).changes > 0 });
  });

  return api;
}
