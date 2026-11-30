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
}

export interface Meta {
  connected: boolean; subdomain: string | null; baseUrl: string;
  timeZone: string | null; lastSuccessfulSync: string | null;
  windowStart: string | null; lookbackMonths: number; syncRunning: boolean;
  counts: Record<string, number>;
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
}

export const date = (v: string | null): string => {
  if (!v) return "—";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleDateString();
};

export const setMoneyVisible = (visible: boolean) => {
  localStorage.setItem("currentrms.moneyVisible", visible ? "1" : "0");
};
export const isMoneyVisible = () => localStorage.getItem("currentrms.moneyVisible") === "1";

export const money = (v: number | null, currency = "AED"): string => {
  if (v == null) return "—";
  if (!isMoneyVisible()) return "••••";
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
