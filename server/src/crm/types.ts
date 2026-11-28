/**
 * Typed shapes for Current RMS API payloads.
 *
 * Field names are taken verbatim from the official API reference
 * (see `docs/current-rms-api-reference.txt`, extracted from
 * api.current-rms.com/api/v1). Only fields we actually consume are typed;
 * everything else is preserved verbatim under `raw`.
 *
 * IMPORTANT: Current RMS does not have a "Work Order" entity. In this
 * application a **Work Order is an Opportunity in the `Order` state**
 * (`state === 3`). See `domain/workOrder.ts`.
 */

/** Opportunity `state` codes (Lifecycle stage). */
export const OPPORTUNITY_STATE = {
  Inquiry: 0,
  Draft: 1,
  Quotation: 2,
  Order: 3,
} as const;
export type OpportunityStateCode = (typeof OPPORTUNITY_STATE)[keyof typeof OPPORTUNITY_STATE];

/** Opportunity `status` codes. */
export const OPPORTUNITY_STATUS = {
  Open: 0,
  Provisional: 1,
  Reserved: 5,
  Active: 20,
  Completed: 40,
  Canceled: 50,
  Lost: 60,
  Dead: 70,
  Postponed: 80,
} as const;

/** Every date/time field Current RMS exposes on an opportunity. */
export interface OpportunityScheduleFields {
  starts_at?: string | null;
  ends_at?: string | null;
  charge_starts_at?: string | null;
  charge_ends_at?: string | null;
  ordered_at?: string | null;
  quote_invalid_at?: string | null;
  /** Extended-scheduler stages. */
  prep_starts_at?: string | null;
  prep_ends_at?: string | null;
  load_starts_at?: string | null;
  load_ends_at?: string | null;
  deliver_starts_at?: string | null;
  deliver_ends_at?: string | null;
  setup_starts_at?: string | null;
  setup_ends_at?: string | null;
  show_starts_at?: string | null;
  show_ends_at?: string | null;
  takedown_starts_at?: string | null;
  takedown_ends_at?: string | null;
  collect_starts_at?: string | null;
  collect_ends_at?: string | null;
  unload_starts_at?: string | null;
  unload_ends_at?: string | null;
  deprep_starts_at?: string | null;
  deprep_ends_at?: string | null;
}

export interface CrmOpportunity extends OpportunityScheduleFields {
  id: number;
  number?: string | null;
  subject?: string | null;
  description?: string | null;
  store_id?: number | null;
  project_id?: number | null;
  member_id?: number | null;
  venue_id?: number | null;
  state?: number | null;
  state_name?: string | null;
  status?: number | null;
  status_name?: string | null;
  reference?: string | null;
  owned_by?: number | null;
  charge_total?: number | null;
  chargeable_days?: number | null;
  use_chargeable_days?: boolean | null;
  open_ended_rental?: boolean | null;
  tag_list?: string[] | string | null;
  custom_fields?: Record<string, unknown> | null;
  created_at?: string | null;
  updated_at?: string | null;
  /** Present when requested with `include[]`. */
  member?: CrmMember | null;
  owner?: CrmUser | null;
  venue?: { id: number; name?: string | null } | null;
  project?: { id: number; name?: string | null } | null;
}

/** A line on an opportunity. `item_id`/`item_type` is the product link. */
export interface CrmOpportunityItem {
  id: number;
  opportunity_id?: number;
  /** Polymorphic reference to the catalogue record (Product / Service). */
  item_id?: number | null;
  item_type?: string | null;
  opportunity_item_type?: string | null;
  name?: string | null;
  transaction_type?: string | number | null;
  quantity?: number | null;
  price?: number | null;
  charge_total?: number | null;
  starts_at?: string | null;
  ends_at?: string | null;
  chargeable_days?: number | null;
  description?: string | null;
  status?: number | null;
  status_name?: string | null;
  path?: string | null;
  has_shortage?: boolean | null;
  is_in_deal?: boolean | null;
  sub_rent?: boolean | null;
  created_at?: string | null;
  updated_at?: string | null;
  /** Embedded via `inc=item`. */
  item?: CrmProduct | null;
}

export interface CrmProduct {
  id: number;
  name?: string | null;
  description?: string | null;
  product_group_id?: number | null;
  product_group?: CrmProductGroup | null;
  barcode?: string | null;
  active?: boolean | null;
  tag_list?: string[] | string | null;
  allowed_stock_type?: string | number | null;
  allowed_stock_type_name?: string | null;
  stock_method?: string | number | null;
  stock_method_name?: string | null;
  icon?: { url?: string | null; image_file_name?: string | null } | null;
  replacement_charge?: number | null;
  weight?: number | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface CrmProductGroup {
  id: number;
  name?: string | null;
  description?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface CrmMember {
  id: number;
  name?: string | null;
  membership_type?: string | null;
  active?: boolean | null;
  tag_list?: string[] | string | null;
  primary_address?: Record<string, unknown> | null;
  emails?: unknown[];
  phones?: unknown[];
  created_at?: string | null;
  updated_at?: string | null;
}

export interface CrmUser {
  id: number;
  name?: string | null;
  email?: string | null;
}

export interface CrmProject {
  id: number;
  name?: string | null;
  description?: string | null;
  member_id?: number | null;
  member?: CrmMember | null;
  starts_at?: string | null;
  ends_at?: string | null;
  reference?: string | null;
  status?: number | null;
  status_name?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface CrmActivity {
  id: number;
  subject?: string | null;
  description?: string | null;
  location?: string | null;
  regarding_id?: number | null;
  regarding_type?: string | null;
  starts_at?: string | null;
  ends_at?: string | null;
  priority?: number | null;
  activity_type_name?: string | null;
  activity_status_name?: string | null;
  completed?: boolean | null;
  owned_by?: number | null;
  created_at?: string | null;
  updated_at?: string | null;
}

/** Wrapper Current RMS uses for single-record responses. */
export interface CrmEnvelope<T> {
  [key: string]: unknown;
  meta?: CrmMeta;
}

export interface CrmMeta {
  total_row_count?: number;
  row_count?: number;
  page?: number;
  per_page?: number;
  [key: string]: unknown;
}

/** A list response: `{ opportunities: [...], meta: {...} }`. */
export interface CrmListResponse<T> {
  items: T[];
  meta: CrmMeta | null;
  /** The plural key Current RMS returned, e.g. `opportunities`. */
  resourceKey: string | null;
}

/** Which endpoint family we are syncing. */
export type SyncEntity =
  | "opportunities"
  | "opportunity_items"
  | "products"
  | "product_groups"
  | "members"
  | "projects"
  | "activities";
