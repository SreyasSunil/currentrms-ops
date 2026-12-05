/**
 * Synchronisation engine.
 *
 * Pulls read-only snapshots from Current RMS into the local SQLite cache so
 * the dashboard, filters and rules can run without hammering the API.
 *
 * Ordering matters: product groups and members are written before products
 * and opportunities so name lookups succeed on first sync.
 *
 * Failure policy: each entity syncs independently. If one entity fails, the
 * others still complete and the run is recorded as `partial`, with the error
 * captured in `api_errors`. Nothing is deleted locally on failure — a failed
 * sync must never leave the dashboard emptier than it was.
 */
import { config, hasCredentials } from "../config.js";
import { CrmHttpClient } from "../crm/http.js";
import { CurrentRmsClient } from "../crm/client.js";
import { CrmApiError } from "../crm/errors.js";
import type { SyncEntity } from "../crm/types.js";
import { all, get, run, transaction, getSetting, setSetting } from "../db/index.js";
import { insertNotification } from "../db/notifications.js";
import { evaluateAllRulesFresh } from "../monitoring/rules.js";
import { resolveTimeZone } from "../domain/duration.js";
import {
  countRows,
  finishSyncRun,
  logApiError,
  saveActivity,
  saveMember,
  saveOpportunity,
  saveOpportunityItem,
  saveProduct,
  saveProductGroup,
  saveProject,
  startSyncRun,
} from "./repository.js";

export interface SyncProgress {
  entity: SyncEntity;
  page: number;
  records: number;
}

export interface SyncOptions {
  /** 'recent' (default) = rolling freshness window; 'backfill' = full history. */
  mode?: "recent" | "backfill";
  /** Only sync these entities (defaults to all). */
  entities?: SyncEntity[];
  /** Cap on pages per entity. */
  maxPages?: number;
  onProgress?: (p: SyncProgress) => void;
  /** Injected for tests. */
  client?: CurrentRmsClient;
}

export interface EntityResult {
  entity: SyncEntity;
  status: "success" | "partial" | "error";
  records: number;
  pages: number;
  error?: string;
}

export interface SyncResult {
  mode: "recent" | "backfill";
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  status: "success" | "partial" | "error";
  entities: EntityResult[];
}

/**
 * Lower bound of the synchronisation window: only opportunities starting from
 * this instant onwards are pulled. Historical jobs are deliberately excluded
 * so that a large account does not spend thousands of API requests (and a
 * large amount of local computation) on data nobody monitors.
 */
export function windowStart(
  months = config.sync.lookbackMonths,
  now = new Date(),
): Date {
  const d = new Date(now.getTime());
  d.setUTCMonth(d.getUTCMonth() - months);
  return d;
}

/** Dependency-ordered so foreign-key lookups resolve on first pass. */
export const SYNC_ORDER: SyncEntity[] = [
  "product_groups",
  "members",
  "products",
  "projects",
  "opportunities",
  "opportunity_items",
  "activities",
];

/** Build a client from the configured credentials. */
export function createClient(): CurrentRmsClient {
  if (!hasCredentials()) {
    throw new Error(
      "Current RMS credentials are not configured. Set CURRENT_RMS_SUBDOMAIN and CURRENT_RMS_API_KEY in .env.",
    );
  }
  const http = new CrmHttpClient({
    baseUrl: config.crm.baseUrl,
    subdomain: config.crm.subdomain,
    apiKey: config.crm.apiKey,
    timeZone: config.crm.timeZone || undefined,
    maxConcurrent: 5,
    maxPerMinute: 60,
    onRetry: ({ attempt, delayMs, reason }) => {
      console.warn(
        `[sync] retrying after ${reason} (attempt ${attempt}, waiting ${delayMs}ms)`,
      );
    },
  });
  return new CurrentRmsClient(http);
}

/**
 * Local-only housekeeping before a sync. Nothing here is sent to Current RMS.
 *
 *  1. Drop opportunities (and their items) that fall outside the monitoring
 *     window, plus Enquiry/Draft records. Neither represents committed work,
 *     so keeping them would inflate record counts and value totals.
 *  2. One-time reset after the line-item product resolution fix: heading rows
 *     and text items were previously mis-stored as products. Clear the local
 *     item table so the incremental item sync rebuilds it correctly.
 */
function prepareLocalData(): void {
  // Historical data is retained; only records outside the full history window
  // and non-committed states are ever pruned.
  const from = windowStart(config.sync.historyMonths).toISOString();
  run('DELETE FROM opportunity_items WHERE opportunity_id IN (SELECT id FROM opportunities WHERE starts_at < ? OR state IN (0, 1))', [from]);
  run('DELETE FROM opportunities WHERE starts_at < ? OR state IN (0, 1)', [from]);
  // One-time: start change detection for items fetched before items_synced_at existed.
  if (getSetting('items_synced_at_v1') !== '1') {
    run('UPDATE opportunities SET items_synced_at = last_seen_at WHERE items_fetched = 1 AND items_synced_at IS NULL');
    setSetting('items_synced_at_v1', '1');
  }
  if (getSetting('item_resolution_v2') !== '1') {
    run('DELETE FROM opportunity_items');
    run('UPDATE opportunities SET items_fetched = 0');
    setSetting('item_resolution_v2', '1');
  }
  rebuildProductUsage();
}

/** Aggregate line-item usage once so the products page never scans them. */
export function rebuildProductUsage(): void {
  transaction(() => {
    run("DELETE FROM product_usage");
    run(`INSERT INTO product_usage (product_id, times_used, last_used_at, recent_jobs)
         SELECT i.product_id, COUNT(*), MAX(o.starts_at),
                COUNT(DISTINCT CASE WHEN o.starts_at >= ?
                  THEN i.opportunity_id END)
           FROM opportunity_items i
           JOIN opportunities o ON o.id = i.opportunity_id
          WHERE i.product_id IS NOT NULL
          GROUP BY i.product_id`, [windowStart().toISOString()]);
  });
}

/** Thrown when a sync is requested while another one is still running. */
export class SyncBusyError extends Error {
  constructor() { super("A synchronisation is already running."); }
}

/**
 * Months of history the last completed backfill covered. A backfill that
 * finished before this was tracked counts as 0, so raising HISTORY_MONTHS (or
 * upgrading from a build that only kept 12 months) triggers a new backfill.
 */
function backfilledMonths(): number {
  // A backfill completed by a build that only recorded the date (1 Dec 2026)
  // left this unset, so every scheduled run became a full 10-year backfill that
  // took over an hour and never finished before the next restart. A recorded
  // completion date means the configured history was covered.
  if (getSetting("history_backfilled_months") == null && getSetting("history_backfilled_at")) {
    setSetting("history_backfilled_months", String(config.sync.historyMonths));
  }
  const n = Number(getSetting("history_backfilled_months") ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** True when the local store does not yet hold the configured history window. */
export function backfillNeeded(): boolean {
  return backfilledMonths() < config.sync.historyMonths;
}

/**
 * Mark runs left as "running" by a previous process (crash, restart, tsx
 * watch reload) as interrupted, so progress and status stay truthful.
 */
export function markInterruptedRuns(): number {
  return run(
    `UPDATE sync_runs SET status = 'interrupted', finished_at = ?,
            error_message = COALESCE(error_message, 'Interrupted: the server stopped before this run finished.')
      WHERE status = 'running'`,
    [new Date().toISOString()],
  ).changes;
}

/** Re-evaluate every active rule against the full local data set. */
export function evaluateRulesAfterSync(): void {
  try {
    const results = evaluateAllRulesFresh({ timeZone: resolveTimeZone(config.crm.timeZone), now: new Date() });
    console.log(`[rules] evaluated ${results.length} rule(s) after sync`);
  } catch (err) {
    console.error("[rules] evaluation after sync failed:", err instanceof Error ? err.message : err);
    insertNotification({
      type: "sync_error",
      title: "Monitoring rules could not be evaluated",
      body: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Run a full synchronisation. Only one run can be in flight at a time, whether
 * it was started by the scheduler, the API or the CLI.
 */
export async function runSync(options: SyncOptions = {}): Promise<SyncResult> {
  if (running) throw new SyncBusyError();
  running = true;
  try {
    return await runSyncLocked(options);
  } finally {
    running = false;
  }
}

/**
 * Start a sync in the background. Returns false when one is already running.
 * Errors are recorded as notifications instead of being thrown.
 */
export function startSync(options: SyncOptions = {}): boolean {
  if (running) return false;
  void runSync(options)
    .then(reportResult)
    .catch((err) => {
      if (err instanceof SyncBusyError) return;
      console.error("[sync] run failed:", err instanceof Error ? err.message : err);
      insertNotification({
        type: "sync_error",
        title: "Synchronisation failed",
        body: err instanceof Error ? err.message : String(err),
      });
    });
  return true;
}

function reportResult(result: SyncResult): void {
  const failed = result.entities.filter((e) => e.status === "error");
  console.log(
    `[sync] ${result.mode} ${result.status} in ${result.durationMs}ms — ` +
      result.entities.map((e) => `${e.entity}=${e.records}`).join(", "),
  );
  if (failed.length) {
    insertNotification({
      type: "sync_error",
      title: "Synchronisation completed with errors",
      body: failed.map((f) => `${f.entity}: ${f.error}`).join("\n").slice(0, 500),
    });
  }
}

async function runSyncLocked(options: SyncOptions): Promise<SyncResult> {
  prepareLocalData();
  const startedAt = new Date();
  const client = options.client ?? createClient();
  const mode = options.mode ?? (backfillNeeded() ? "backfill" : "recent");
  // A backfill walks the whole history window, so allow far more pages than a
  // routine run; SYNC_MAX_PAGES stays the cap for routine syncs.
  const maxPages = options.maxPages ?? (mode === "backfill" ? Math.max(config.sync.maxPages, 5000) : config.sync.maxPages);
  const windowMonths = mode === "backfill" ? config.sync.historyMonths : config.sync.lookbackMonths;
  const wanted = new Set<SyncEntity>(options.entities ?? SYNC_ORDER);
  const ordered = SYNC_ORDER.filter((e) => wanted.has(e));

  const results: EntityResult[] = [];

  for (const entity of ordered) {
    const runId = startSyncRun(entity);
    const t0 = Date.now();
    const entityStartedAt = new Date(t0).toISOString();
    // Backfill only widens the *jobs* window; members, products etc. aren't
    // date-windowed, so they stay incremental instead of re-downloading everything.
    const since = incrementalSince(entity, entity === "opportunities" ? mode : "recent");
    let records = 0;
    let pages = 0;
    try {
      records = await syncEntity(client, entity, maxPages, windowMonths, since, (page, count, totalRows, perPage) => {
        pages = Math.max(pages, page);
        const totalPages = totalRows && perPage
          ? Math.ceil(totalRows / perPage)
          : totalRows ?? null;
        // Stream progress into sync_runs so the UI can show a real percentage.
        run(
          "UPDATE sync_runs SET pages_fetched = ?, records_seen = ?, total_pages = ?, total_records = ? WHERE id = ?",
          [pages, count, totalPages, totalRows ?? null, runId],
        );
        options.onProgress?.({ entity, page, records: count });
      });
      // The next routine run asks only for records changed since this one
      // started (anything changed during the run is caught by the overlap).
      if (INCREMENTAL_ENTITIES.has(entity)) {
        setSetting(`sync_cursor_${entity}`, entityStartedAt);
        if (since == null) setSetting(`sync_full_${entity}`, entityStartedAt);
      }
      if (since != null) console.log(`[sync] ${entity}: ${records} changed since ${since}`);
      finishSyncRun(runId, {
        status: "success",
        pagesFetched: pages,
        recordsSeen: records,
        recordsUpserted: records,
        durationMs: Date.now() - t0,
      });
      results.push({ entity, status: "success", records, pages });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logApiError({
        entity,
        endpoint: entity,
        method: "GET",
        statusCode: err instanceof CrmApiError ? err.status : null,
        kind: err instanceof CrmApiError ? err.kind : "unknown",
        message,
        detail: err instanceof CrmApiError ? err.body : undefined,
      });
      finishSyncRun(runId, {
        status: "error",
        pagesFetched: pages,
        recordsSeen: records,
        durationMs: Date.now() - t0,
        errorMessage: message,
      });
      results.push({ entity, status: "error", records, pages, error: message });
    }
  }

  const finishedAt = new Date();
  const failed = results.filter((r) => r.status === "error");
  const status: SyncResult["status"] =
    failed.length === 0 ? "success" : failed.length === results.length ? "error" : "partial";

  const syncResult: SyncResult = {
    mode,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt.getTime() - startedAt.getTime(),
    status,
    entities: results,
  };

  if (status === "success") setLastSuccess(syncResult.finishedAt);
  // The backfill is about jobs only: record it as soon as the jobs pass
  // succeeded, even if an unrelated entity (e.g. activities) failed.
  if (mode === "backfill" && results.some((r) => r.entity === "opportunities" && r.status === "success")) {
    setSetting("history_backfilled_at", syncResult.finishedAt);
    setSetting("history_backfilled_months", String(windowMonths));
  }

  // Monitoring only works if rules run on their own: re-evaluate whenever the
  // opportunity data or its line items were refreshed.
  // Only when something actually changed: evaluation reads every line item
  // (~3-4 s on the thread that serves pages), and with incremental syncs most
  // runs change nothing, so re-evaluating could not change any result.
  const refreshed = results.some((r) =>
    (r.entity === "opportunities" || r.entity === "opportunity_items") && r.status === "success"
    // For items, "pages" counts jobs processed: a job found to have no items
    // still changes outcomes (unknown -> known empty).
    && (r.records > 0 || r.pages > 0));
  if (refreshed) evaluateRulesAfterSync();

  return syncResult;
}

// ---------------------------------------------------------------------------
// Incremental sync
// ---------------------------------------------------------------------------
// Every routine run used to re-download all members (~157 pages), products
// (~88) and every job in the window — ~6-7 min at the API's 60 req/min, almost
// all unchanged. Current RMS honours `updated_at_gteq` (verified: 15 622
// members -> 13 changed in 3 days, 8 728 products -> 6, 4 225 jobs -> 162), so
// routine runs fetch only what changed. Entities not listed (product groups:
// one page; projects/activities: a few pages, filter unverified) stay full.
const INCREMENTAL_ENTITIES: ReadonlySet<SyncEntity> = new Set(["members", "products", "opportunities"]);
const CURSOR_OVERLAP_MS = 10 * 60_000;

/** `updated_at_gteq` value for a routine run, or null for a full fetch. */
export function incrementalSince(entity: SyncEntity, mode: "recent" | "backfill", now = Date.now()): string | null {
  if (mode === "backfill" || !INCREMENTAL_ENTITIES.has(entity)) return null;
  const cursor = getSetting(`sync_cursor_${entity}`);
  const lastFull = getSetting(`sync_full_${entity}`);
  if (!cursor || !lastFull) return null;
  // A periodic full sweep catches deletions and anything a filter can miss.
  if (now - Date.parse(lastFull) > config.sync.fullSweepHours * 3_600_000) return null;
  const t = Date.parse(cursor);
  return Number.isFinite(t) ? new Date(t - CURSOR_OVERLAP_MS).toISOString() : null;
}

/** Sync one entity, returning the number of records written. */
async function syncEntity(
  client: CurrentRmsClient,
  entity: SyncEntity,
  maxPages: number,
  windowMonths: number,
  since: string | null,
  onpage: (page: number, records: number, totalRows?: number | null, perPage?: number) => void,
): Promise<number> {
  const changed = since ? { updated_at_gteq: since } : {};
  const syncedAt = new Date().toISOString();
  let count = 0;

  switch (entity) {
    case "product_groups": {
      for await (const { record, page, totalRows, perPage } of client.paginateProductGroups(
        { filterMode: "all" },
        maxPages,
      )) {
        saveProductGroup(record, syncedAt);
        count++;
        onpage(page, count, totalRows, perPage);
      }
      return count;
    }

    case "members": {
      for await (const { record, page, totalRows, perPage } of client.paginateMembers(
        { filterMode: "all", filters: changed },
        maxPages,
      )) {
        saveMember(record, syncedAt);
        count++;
        onpage(page, count, totalRows, perPage);
      }
      return count;
    }

    case "products": {
      for await (const { record, page, totalRows, perPage } of client.paginateProducts(
        { filterMode: "all", filters: changed },
        maxPages,
      )) {
        saveProduct(record, syncedAt);
        count++;
        onpage(page, count, totalRows, perPage);
      }
      return count;
    }

    case "projects": {
      for await (const { record, page, totalRows, perPage } of client.paginateProjects(
        { filterMode: "all" },
        maxPages,
      )) {
        saveProject(record, syncedAt);
        count++;
        onpage(page, count, totalRows, perPage);
      }
      return count;
    }

    case "opportunities": {
      // `filtermode=all` is essential: the default scope hides completed and
      // cancelled jobs, which monitoring still needs to see historically.
      // `starts_at_gteq` pushes the 2-month window into the API itself — the
      // filter is verified against the official Ransack predicate list.
      // Incremental: any retained job (full history window) changed since the
      // cursor, so edits to older jobs are picked up too.
      const from = windowStart(since ? config.sync.historyMonths : windowMonths).toISOString();
      for await (const { record, page, totalRows, perPage } of client.paginateOpportunities(
        { filterMode: "all", filters: { starts_at_gteq: from, state_in: [2, 3], ...changed }, include: ["member", "owner", "project"] },
        maxPages,
      )) {
        saveOpportunity(record, syncedAt);
        count++;
        onpage(page, count, totalRows, perPage);
      }
      return count;
    }

    case "opportunity_items": {
      // V2.1 keeps items off the list endpoint, so fetch them per opportunity.
      // Every stored opportunity needs its items: department isolation and
      // product rules both depend on them. Incremental: only opportunities that
      // are new or changed since their items were last read. Newest first, and
      // capped per run (SYNC_ITEMS_PER_RUN) so the first catch-up of thousands
      // of jobs is spread across runs instead of blocking syncs for hours.
      const targets = all<{ id: number }>(
        `SELECT id FROM opportunities
          WHERE items_fetched = 0 OR (items_synced_at IS NOT NULL AND crm_updated_at > items_synced_at)
          ORDER BY starts_at DESC
          LIMIT ?`,
        [config.sync.itemsPerRun],
      );
      for (let i = 0; i < targets.length; i++) {
        const oppId = targets[i].id;
        const items = await client.getOpportunityItems(oppId, {}, 20);
        if (items.length) {
          // One transaction per opportunity keeps the parent/child write atomic.
          transaction(() => {
            for (const item of items) saveOpportunityItem(item, syncedAt);
          });
        }
        // Record that we *asked*, even when the answer was "no items" —
        // without this, product conditions could not tell an empty quote from
        // one whose items were never fetched.
        // items_synced_at (not last_seen_at, which every opportunity upsert
        // overwrites) is what change detection compares crm_updated_at with.
        run(
          "UPDATE opportunities SET items_fetched = 1, items_synced_at = ? WHERE id = ?",
          [new Date().toISOString(), oppId],
        );
        count += items.length;
        onpage(i + 1, i + 1, targets.length, 1);
      }
      rebuildProductUsage();
      return count;
    }

    case "activities": {
      for await (const { record, page, totalRows, perPage } of client.paginateActivities(
        { filterMode: "all" },
        maxPages,
      )) {
        saveActivity(record, syncedAt);
        count++;
        onpage(page, count, totalRows, perPage);
      }
      return count;
    }

    default: {
      const exhaustive: never = entity;
      throw new Error(`Unknown entity: ${String(exhaustive)}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------

let timer: NodeJS.Timeout | null = null;
let running = false;

function setLastSuccess(iso: string): void {
  run(
    `INSERT INTO app_settings (key, value, updated_at) VALUES ('last_successful_sync', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [iso, iso],
  );
}

export function getLastSuccessfulSync(): string | null {
  const row = get<{ value: string }>(
    "SELECT value FROM app_settings WHERE key = 'last_successful_sync'",
  );
  return row?.value ?? null;
}

/**
 * Start the periodic sync loop.
 *
 * Overlap is prevented: if a run is still in flight when the timer fires, the
 * tick is skipped rather than queued, so a slow API can never cause a pile-up
 * of concurrent requests against the 60/min limit.
 */
export function startScheduler(intervalMinutes = config.sync.intervalMinutes): void {
  if (timer) return;
  // SYNC_INTERVAL_MINUTES=0: no automatic sync (e.g. a development copy that
  // must not compete with the office server for the shared API rate limit).
  // "Run sync" in Settings still works.
  if (intervalMinutes <= 0) {
    console.log("[sync] automatic sync is off (SYNC_INTERVAL_MINUTES=0)");
    return;
  }
  const ms = intervalMinutes * 60_000;
  const tick = async () => {
    // Skip (don't queue) a tick while any run — scheduled or manual — is in
    // flight, so a slow API never piles up concurrent requests.
    if (running || !hasCredentials()) return;
    startSync();
  };

  timer = setInterval(tick, ms);
  // Do not keep the process alive solely for the timer.
  timer.unref?.();
  console.log(`[sync] scheduled every ${intervalMinutes} minute(s)`);
}

export function stopScheduler(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

export function isSyncRunning(): boolean {
  return running;
}

/** Insert a local notification (never sent anywhere — no write-back). */
export { insertNotification } from "../db/notifications.js";

/** Total row count helper used by the sync summary endpoint. */
export { countRows };
