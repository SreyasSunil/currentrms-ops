/**
 * Transforms Current RMS payloads into local rows.
 *
 * All transformations are lossless: the original payload is preserved in the
 * `raw` column, and any field we do not explicitly model is still retrievable.
 * Derived columns (`is_work_order`, `duration_minutes`, `product_group_id`)
 * are computed here so that query code never has to re-derive them.
 */
import { upsert, run, all, get } from "../db/index.js";
import {
  durationMs,
  parseInstant,
} from "../domain/duration.js";
import { isWorkOrder } from "../domain/workOrder.js";
import type {
  CrmActivity,
  CrmMember,
  CrmOpportunity,
  CrmOpportunityItem,
  CrmProduct,
  CrmProductGroup,
  CrmProject,
} from "../crm/types.js";

const nowIso = () => new Date().toISOString();

function jsonString(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

function str(value: unknown): string | null {
  if (value == null) return null;
  const s = String(value).trim();
  return s === "" ? null : s;
}

function num(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function bool01(value: unknown): number | null {
  if (value == null) return null;
  return value ? 1 : 0;
}

/** All schedule fields we persist, in one place so nothing is missed. */
const SCHEDULE_FIELDS = [
  "starts_at",
  "ends_at",
  "charge_starts_at",
  "charge_ends_at",
  "ordered_at",
  "quote_invalid_at",
  "prep_starts_at",
  "prep_ends_at",
  "load_starts_at",
  "load_ends_at",
  "deliver_starts_at",
  "deliver_ends_at",
  "setup_starts_at",
  "setup_ends_at",
  "show_starts_at",
  "show_ends_at",
  "takedown_starts_at",
  "takedown_ends_at",
  "collect_starts_at",
  "collect_ends_at",
  "unload_starts_at",
  "unload_ends_at",
  "deprep_starts_at",
  "deprep_ends_at",
] as const;

// ---------------------------------------------------------------------------
// Opportunities
// ---------------------------------------------------------------------------

export function opportunityRow(opp: CrmOpportunity, syncedAt = nowIso()) {
  const ms = durationMs(opp.starts_at, opp.ends_at);
  const iso = (v: unknown) => (parseInstant(v) ? String(v) : null);

  const row: Record<string, unknown> = {
    id: opp.id,
    number: str(opp.number),
    subject: str(opp.subject),
    description: str(opp.description),
    state: num(opp.state),
    state_name: str(opp.state_name),
    status: num(opp.status),
    status_name: str(opp.status_name),
    member_id: num(opp.member_id),
    member_name: str(opp.member?.name) ?? null,
    project_id: num(opp.project_id),
    project_name: str(opp.project?.name) ?? null,
    venue_id: num(opp.venue_id),
    venue_name: str(opp.venue?.name) ?? null,
    store_id: num(opp.store_id),
    owned_by: num(opp.owned_by),
    owner_name: str(opp.owner?.name) ?? null,
    reference: str(opp.reference),
    charge_total: num(opp.charge_total),
    chargeable_days: num(opp.chargeable_days),
    use_chargeable_days: bool01(opp.use_chargeable_days),
    open_ended_rental: bool01(opp.open_ended_rental),
    tag_list: jsonString(opp.tag_list),
    custom_fields: jsonString(opp.custom_fields),
    is_work_order: isWorkOrder(opp) ? 1 : 0,
    duration_minutes: ms != null ? Math.round((ms / 60_000) * 100) / 100 : null,
    duration_available: ms != null ? 1 : 0,
    last_seen_at: syncedAt,
    crm_created_at: str(opp.created_at),
    crm_updated_at: str(opp.updated_at),
    raw: JSON.stringify(opp),
    synced_at: syncedAt,
  };

  const source = opp as unknown as Record<string, unknown>;
  for (const f of SCHEDULE_FIELDS) {
    row[f] = iso(source[f]);
  }

  // Preserve the member/owner names from the embedded association when the
  // flat field was not supplied by the list endpoint.
  if (!row.member_name && opp.member?.name) row.member_name = str(opp.member.name);
  if (!row.owner_name && opp.owner?.name) row.owner_name = str(opp.owner.name);
  if (!row.project_name && opp.project?.name) row.project_name = str(opp.project.name);
  if (!row.venue_name && opp.venue?.name) row.venue_name = str(opp.venue.name);

  return row;
}

/**
 * Upsert an opportunity, stamping `first_seen_at` on insert only.
 * `member_name` / `project_name` are filled in from local tables when the API
 * payload did not embed them (V2.1 list responses omit associations).
 */
export function saveOpportunity(opp: CrmOpportunity, syncedAt = nowIso()): void {
  const row = opportunityRow(opp, syncedAt);

  if (row.member_name == null && row.member_id != null) {
    const m = get<{ name: string }>("SELECT name FROM members WHERE id = ?", [row.member_id]);
    if (m?.name) row.member_name = m.name;
  }
  if (row.project_name == null && row.project_id != null) {
    const p = get<{ name: string }>("SELECT name FROM projects WHERE id = ?", [row.project_id]);
    if (p?.name) row.project_name = p.name;
  }
  if (row.venue_name == null && row.venue_id != null) {
    const v = get<{ name: string }>("SELECT name FROM members WHERE id = ?", [row.venue_id]);
    if (v?.name) row.venue_name = v.name;
  }

  const existing = get<{ first_seen_at: string }>(
    "SELECT first_seen_at FROM opportunities WHERE id = ?",
    [opp.id],
  );
  row.first_seen_at = existing?.first_seen_at ?? syncedAt;

  upsert("opportunities", row, "id");
}

// ---------------------------------------------------------------------------
// Opportunity items → product / product-group resolution
// ---------------------------------------------------------------------------

export function saveOpportunityItem(
  item: CrmOpportunityItem,
  syncedAt = nowIso(),
): void {
  const embedded = item.item;
  const itemType = str(item.item_type);
  // Only real Product lines resolve to a Product. Title/group rows have no
  // item_type, and TextItem rows carry a meaningless item_id of 1; treating
  // either as a product would make group filters silently wrong.
  const isProductLine = itemType === "Product";
  const productId = isProductLine ? (num(item.item_id) ?? num(embedded?.id)) : null;
  let productGroupId: number | null = null;
  let productName: string | null = null;

  if (embedded) {
    productGroupId = num(embedded.product_group_id);
    productName = str(embedded.name);
  }
  if (productGroupId == null && productId != null) {
    const p = get<{ product_group_id: number | null }>(
      "SELECT product_group_id FROM products WHERE id = ?",
      [productId],
    );
    productGroupId = p?.product_group_id ?? null;
  }

  const pathStr = str(item.path) ?? "";
  const row: Record<string, unknown> = {
    id: item.id,
    opportunity_id: num(item.opportunity_id) ?? null,
    item_id: num(item.item_id),
    item_type: str(item.item_type),
    name: str(item.name) ?? productName,
    transaction_type: str(item.transaction_type),
    quantity: num(item.quantity),
    price: num(item.price),
    charge_total: num(item.charge_total),
    starts_at: str(item.starts_at),
    ends_at: str(item.ends_at),
    chargeable_days: num(item.chargeable_days),
    description: str(item.description),
    status: num(item.status),
    status_name: str(item.status_name),
    path: pathStr || null,
    // Current RMS renders the item tree as `0001`, `0001-0002`, … and does
    // not flag heading rows. A row with no item_type is a Title group.
    is_group: itemType == null ? 1 : 0,
    is_subtotal: str(item.opportunity_item_type)?.toLowerCase() === "subtotal" ? 1 : 0,
    is_accessory: str(item.opportunity_item_type)?.toLowerCase() === "accessory" ? 1 : 0,
    has_shortage: bool01(item.has_shortage),
    product_id: productId,
    product_group_id: productGroupId,
    raw: JSON.stringify(item),
    synced_at: syncedAt,
  };

  if (row.opportunity_id == null) {
    // `opportunity_items` id is globally unique in Current RMS; fall back to
    // looking the parent up rather than dropping the row.
    const parent = get<{ opportunity_id: number }>(
      "SELECT opportunity_id FROM opportunity_items WHERE id = ?",
      [item.id],
    );
    if (!parent) return; // cannot place it — skip rather than write an orphan
    row.opportunity_id = parent.opportunity_id;
  }

  upsert("opportunity_items", row, "id");
}

// ---------------------------------------------------------------------------
// Products & product groups
// ---------------------------------------------------------------------------

export function saveProductGroup(g: CrmProductGroup, syncedAt = nowIso()): void {
  upsert(
    "product_groups",
    {
      id: g.id,
      name: str(g.name),
      description: str(g.description),
      raw: JSON.stringify(g),
      synced_at: syncedAt,
    },
    "id",
  );
}

export function saveProduct(p: CrmProduct, syncedAt = nowIso()): void {
  const groupId = num(p.product_group_id);
  let groupName = str(p.product_group?.name);
  if (groupName == null && groupId != null) {
    const g = get<{ name: string }>("SELECT name FROM product_groups WHERE id = ?", [groupId]);
    groupName = g?.name ?? null;
  }

  upsert(
    "products",
    {
      id: p.id,
      name: str(p.name),
      description: str(p.description),
      product_group_id: groupId,
      product_group_name: groupName,
      barcode: str(p.barcode),
      active: bool01(p.active),
      allowed_stock_type: str(p.allowed_stock_type),
      stock_method: str(p.stock_method),
    stock_method_name: str(p.stock_method_name),
    stock_type_name: str(p.allowed_stock_type_name),
    icon_url: str(p.icon?.url),
      replacement_charge: num(p.replacement_charge),
      weight: num(p.weight),
      tag_list: jsonString(p.tag_list),
      raw: JSON.stringify(p),
      synced_at: syncedAt,
    },
    "id",
  );
}

// ---------------------------------------------------------------------------
// Members, projects, activities
// ---------------------------------------------------------------------------

export function saveMember(m: CrmMember, syncedAt = nowIso()): void {
  upsert(
    "members",
    {
      id: m.id,
      name: str(m.name),
      membership_type: str(m.membership_type),
      active: bool01(m.active),
      tag_list: jsonString(m.tag_list),
      primary_address: jsonString(m.primary_address),
      raw: JSON.stringify(m),
      synced_at: syncedAt,
    },
    "id",
  );
}

export function saveProject(p: CrmProject, syncedAt = nowIso()): void {
  upsert(
    "projects",
    {
      id: p.id,
      name: str(p.name),
      description: str(p.description),
      member_id: num(p.member_id),
      member_name: str(p.member?.name) ?? null,
      starts_at: str(p.starts_at),
      ends_at: str(p.ends_at),
      reference: str(p.reference),
      status: num(p.status),
      status_name: str(p.status_name),
      raw: JSON.stringify(p),
      synced_at: syncedAt,
    },
    "id",
  );
}

export function saveActivity(a: CrmActivity, syncedAt = nowIso()): void {
  const ms = durationMs(a.starts_at, a.ends_at);
  upsert(
    "activities",
    {
      id: a.id,
      subject: str(a.subject),
      description: str(a.description),
      location: str(a.location),
      regarding_id: num(a.regarding_id),
      regarding_type: str(a.regarding_type),
      starts_at: str(a.starts_at),
      ends_at: str(a.ends_at),
      duration_minutes: ms != null ? Math.round((ms / 60_000) * 100) / 100 : null,
      priority: num(a.priority),
      activity_type_name: str(a.activity_type_name),
      activity_status_name: str(a.activity_status_name),
      completed: bool01(a.completed),
      owned_by: num(a.owned_by),
      raw: JSON.stringify(a),
      synced_at: syncedAt,
    },
    "id",
  );
}

// ---------------------------------------------------------------------------
// Bookkeeping
// ---------------------------------------------------------------------------

export function startSyncRun(entity: string): number {
  const res = run(
    "INSERT INTO sync_runs (entity, started_at, status) VALUES (?, ?, 'running')",
    [entity, nowIso()],
  );
  return Number(res.lastInsertRowid);
}

export function finishSyncRun(
  id: number,
  update: {
    status: "success" | "partial" | "error";
    pagesFetched?: number;
    recordsSeen?: number;
    recordsUpserted?: number;
    durationMs?: number;
    errorMessage?: string | null;
    detail?: unknown;
  },
): void {
  run(
    `UPDATE sync_runs
        SET finished_at = ?, status = ?, pages_fetched = ?, records_seen = ?,
            records_upserted = ?, duration_ms = ?, error_message = ?, detail = ?
      WHERE id = ?`,
    [
      nowIso(),
      update.status,
      update.pagesFetched ?? 0,
      update.recordsSeen ?? 0,
      update.recordsUpserted ?? 0,
      update.durationMs ?? null,
      update.errorMessage ?? null,
      update.detail != null ? JSON.stringify(update.detail) : null,
      id,
    ],
  );
}

export function logApiError(entry: {
  entity?: string | null;
  endpoint: string;
  method?: string;
  statusCode?: number | null;
  kind?: string | null;
  message: string;
  detail?: unknown;
}): void {
  run(
    `INSERT INTO api_errors (occurred_at, entity, endpoint, method, status_code, kind, message, detail)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      nowIso(),
      entry.entity ?? null,
      entry.endpoint,
      entry.method ?? "GET",
      entry.statusCode ?? null,
      entry.kind ?? null,
      entry.message.slice(0, 2000),
      entry.detail != null ? JSON.stringify(entry.detail).slice(0, 4000) : null,
    ],
  );
}

export function countRows(table: string): number {
  const row = get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`);
  return row?.n ?? 0;
}

export function tableCounts(): Record<string, number> {
  const rows = all<{ name: string; n: number }>(
    `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`,
  );
  const out: Record<string, number> = {};
  for (const r of rows) out[r.name] = countRows(r.name);
  return out;
}
