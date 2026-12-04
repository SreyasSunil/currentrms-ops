import type { ReactNode } from "react";

export interface Pagination { page: number; pageSize: number; total: number; pages: number }
export interface Page<T> { items: T[]; pagination: Pagination }

export interface Opportunity {
  id: number; number: string | null; subject: string | null;
  state: number | null; state_name: string | null;
  status: number | null; status_name: string | null;
  member_id: number | null; member_name: string | null;
  project_id: number | null; project_name: string | null;
  venue_id: number | null; venue_name: string | null; venue: string | null;
  delivery_country: string | null; country_code: string | null; currency: string | null;
  owned_by: number | null; owner_name: string | null;
  starts_at: string | null; ends_at: string | null;
  charge_starts_at: string | null; charge_ends_at: string | null;
  setup_starts_at: string | null;
  charge_total: number | null; chargeable_days: number | null;
  duration_minutes: number | null; duration_available: number;
  reference: string | null; is_work_order: number;
}

export interface Notification {
  id: number; type: string; title: string; body: string | null;
  read: number; created_at: string;
  /** Jobs this notice is about (scoped to the viewer); the first 25. */
  jobs?: Array<{ id: number; number: string | null; subject: string | null; starts_at: string | null }>;
  jobCount?: number;
}

export interface CustomRolePermissions {
  valueVisibility: boolean;
  quotationVisibility: boolean;
  productGroupIds: number[] | null;
  manageRules: boolean;
  salesAccess?: boolean;
}

export interface CustomRole {
  id: number;
  name: string;
  description: string | null;
  permissions: CustomRolePermissions;
  created_at?: string;
  updated_at?: string;
}

/** How many jobs have their line items synced (product data is partial until equal). */
export interface ItemsCoverage { fetched: number; total: number }

export interface Meta {
  connected: boolean; subdomain: string | null; baseUrl: string;
  timeZone: string | null; lastSuccessfulSync: string | null;
  windowStart: string | null; lookbackMonths: number; historyMonths: number;
  historyBackfilledAt: string | null; syncRunning: boolean;
  itemsCoverage: ItemsCoverage;
  counts: Record<string, number>;
}

export interface SyncStatusRun {
  entity: string; status: string; started_at: string; finished_at: string | null;
  pages_fetched: number; records_seen: number; records_upserted: number;
  total_pages: number | null; total_records: number | null;
  duration_ms: number | null; error_message: string | null; percent: number | null;
}
export interface SyncStatus { running: boolean; runs: SyncStatusRun[] }

export function progressOf(run: Pick<SyncStatusRun, "percent" | "pages_fetched" | "total_pages" | "records_seen" | "total_records">): number | null {
  if (run.percent != null) return run.percent;
  if (run.total_pages && run.total_pages > 0) return Math.min(100, Math.round((run.pages_fetched / run.total_pages) * 100));
  if (run.total_records && run.total_records > 0) return Math.min(100, Math.round((run.records_seen / run.total_records) * 100));
  return null;
}

export interface TreeProduct {
  id: number; name: string; quantity: number | null; chargeTotal: number | null;
  productGroupId: number | null; productGroupName: string | null;
  kind: "product" | "note"; titleGroup: string;
}
export interface ProductGroupSummary {
  productGroupId: number | null; name: string;
  products: TreeProduct[]; chargeTotal: number;
}

export interface ColumnDef<T = Record<string, unknown>> {
  key: string;
  label: string;
  /** Default visibility. Optional columns start hidden. */
  optional?: boolean;
  render?: (row: T) => ReactNode;
  /** false for columns with nothing meaningful to sort by (images, progress bars). */
  sortable?: boolean;
  /** Plain value for CSV export; defaults to the raw field (dates formatted). */
  exportValue?: (row: T) => string | number | null;
}

/** Timezone used for all date display; set from /api/meta on app load. */
let displayZone = localStorage.getItem("currentrms.timeZone")
  || Intl.DateTimeFormat().resolvedOptions().timeZone
  || "UTC";
export function setDisplayTimeZone(zone: string | null | undefined): void {
  if (!zone) return;
  displayZone = zone;
  localStorage.setItem("currentrms.timeZone", zone);
}
export function getDisplayTimeZone(): string { return displayZone; }

/** DD/MM/YYYY HH:MM in the document timezone, matching Current RMS. */
export function dateTime(v: string | null): string {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: displayZone, day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${get("day")}/${get("month")}/${get("year")} ${hour}:${get("minute")}`;
}
/** DD/MM/YYYY (same timezone). */
export const date = (v: string | null): string => {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: displayZone, day: "2-digit", month: "2-digit", year: "numeric",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")}/${get("month")}/${get("year")}`;
};

export const setMoneyVisible = (visible: boolean) => {
  localStorage.setItem("currentrms.moneyVisible", visible ? "1" : "0");
};
export const isMoneyVisible = () => localStorage.getItem("currentrms.moneyVisible") === "1";

export const money = (v: number | null, currency = "AED"): string => {
  if (v == null) return "—";
  // Reads as intentional, not as a loading glitch; "Values" in the top bar reveals it.
  if (!isMoneyVisible()) return "Hidden";
  try {
    return v.toLocaleString(undefined, { style: "currency", currency, maximumFractionDigits: 0 });
  } catch {
    return `${currency} ${v.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
  }
};

export const ago = (v: string | null): string => {
  if (!v) return "never";
  const min = Math.round((Date.now() - new Date(v).getTime()) / 60000);
  if (!Number.isFinite(min) || min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const h = Math.round(min / 60);
  return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
};
