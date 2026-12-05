/**
 * SQLite schema.
 *
 * The structure mirrors what the Current RMS API actually returns (see
 * `docs/current-rms-api-reference.txt`), not an imagined model:
 *
 *   - `opportunities` holds every schedule field the API exposes, including
 *     all nine extended-scheduler stages, so duration monitoring can run
 *     entirely against local data without further API calls.
 *   - `opportunity_items` keeps `item_id`/`item_type` (the polymorphic link to
 *     a Product) and resolves `product_id` + `product_group_id` at sync time.
 *   - Product groups are stored on products, because Current RMS attaches
 *     product groups to *products* — never directly to opportunities.
 *   - `raw` columns preserve the original JSON payload so field additions on
 *     the API side never silently lose data.
 *
 * Read-only guarantee: this schema contains no table that writes back to
 * Current RMS. Synchronisation only ever inserts/updates LOCAL rows.
 */

export const SCHEMA_SQL = /* sql */ `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------
-- Synchronisation bookkeeping
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sync_runs (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  entity            TEXT NOT NULL,
  started_at        TEXT NOT NULL,
  finished_at       TEXT,
  status            TEXT NOT NULL DEFAULT 'running',
    -- running | success | partial | error
  pages_fetched     INTEGER NOT NULL DEFAULT 0,
  records_seen      INTEGER NOT NULL DEFAULT 0,
  records_upserted  INTEGER NOT NULL DEFAULT 0,
  total_pages       INTEGER,
  total_records     INTEGER,
  duration_ms       INTEGER,
  error_message     TEXT,
  detail            TEXT
);
CREATE INDEX IF NOT EXISTS idx_sync_runs_entity_started
  ON sync_runs(entity, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_runs_started
  ON sync_runs(started_at DESC);

CREATE TABLE IF NOT EXISTS api_errors (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  occurred_at TEXT NOT NULL,
  entity      TEXT,
  endpoint    TEXT NOT NULL,
  method      TEXT NOT NULL DEFAULT 'GET',
  status_code INTEGER,
  kind        TEXT,
  message     TEXT NOT NULL,
  detail      TEXT
);
CREATE INDEX IF NOT EXISTS idx_api_errors_occurred ON api_errors(occurred_at DESC);

-- ---------------------------------------------------------------------
-- People & CRM
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS members (
  id              INTEGER PRIMARY KEY,
  name            TEXT,
  membership_type TEXT,      -- Organisation | Contact | User | Venue | Vehicle
  active          INTEGER,
  tag_list        TEXT,      -- JSON array
  primary_address TEXT,      -- JSON object
  raw             TEXT NOT NULL,
  synced_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_members_name ON members(name);
CREATE INDEX IF NOT EXISTS idx_members_type ON members(membership_type);

-- ---------------------------------------------------------------------
-- Products & rates
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS product_groups (
  id          INTEGER PRIMARY KEY,
  name        TEXT,
  description TEXT,
  raw         TEXT NOT NULL,
  synced_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_product_groups_name ON product_groups(name);

-- Pre-aggregated product usage, rebuilt once per sync. Reading this table
-- keeps the Product Monitoring page fast instead of scanning 260k line items
-- for every request.
CREATE TABLE IF NOT EXISTS product_usage (
  product_id   INTEGER PRIMARY KEY,
  times_used   INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,
  recent_jobs  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS products (
  id                INTEGER PRIMARY KEY,
  name              TEXT,
  description       TEXT,
  product_group_id  INTEGER,
  product_group_name TEXT,          -- denormalised for fast group filters
  barcode           TEXT,
  active            INTEGER,
  allowed_stock_type TEXT,
  stock_method      TEXT,
  stock_method_name TEXT,
  stock_type_name   TEXT,
  icon_url          TEXT,
  replacement_charge REAL,
  weight            REAL,
  tag_list          TEXT,           -- JSON array
  raw               TEXT NOT NULL,
  synced_at         TEXT NOT NULL,
  FOREIGN KEY (product_group_id) REFERENCES product_groups(id)
    ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_products_group ON products(product_group_id);
CREATE INDEX IF NOT EXISTS idx_products_name ON products(name);
CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);

-- ---------------------------------------------------------------------
-- Projects
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS projects (
  id           INTEGER PRIMARY KEY,
  name         TEXT,
  description  TEXT,
  member_id    INTEGER,
  member_name  TEXT,
  starts_at    TEXT,
  ends_at      TEXT,
  reference    TEXT,
  status       INTEGER,
  status_name  TEXT,
  raw          TEXT NOT NULL,
  synced_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_projects_member ON projects(member_id);
CREATE INDEX IF NOT EXISTS idx_projects_starts ON projects(starts_at);

-- ---------------------------------------------------------------------
-- Opportunities (a Work Order is an Opportunity in state = Order)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS opportunities (
  id                 INTEGER PRIMARY KEY,
  number             TEXT,
  subject            TEXT,
  description        TEXT,

  state              INTEGER,
  state_name         TEXT,
  status             INTEGER,
  status_name        TEXT,

  member_id          INTEGER,
  member_name        TEXT,
  project_id         INTEGER,
  project_name       TEXT,
  venue_id           INTEGER,
  venue_name         TEXT,
  store_id           INTEGER,
  owned_by           INTEGER,
  owner_name         TEXT,

  -- Core schedule
  starts_at          TEXT,
  ends_at            TEXT,
  charge_starts_at   TEXT,
  charge_ends_at     TEXT,
  ordered_at         TEXT,
  quote_invalid_at   TEXT,

  -- Extended scheduler stages (all optional in Current RMS)
  prep_starts_at     TEXT,  prep_ends_at     TEXT,
  load_starts_at     TEXT,  load_ends_at     TEXT,
  deliver_starts_at  TEXT,  deliver_ends_at  TEXT,
  setup_starts_at    TEXT,  setup_ends_at    TEXT,
  show_starts_at     TEXT,  show_ends_at     TEXT,
  takedown_starts_at TEXT,  takedown_ends_at TEXT,
  collect_starts_at  TEXT,  collect_ends_at  TEXT,
  unload_starts_at   TEXT,  unload_ends_at   TEXT,
  deprep_starts_at   TEXT,  deprep_ends_at   TEXT,

  reference          TEXT,
  charge_total       REAL,
  chargeable_days    REAL,
  use_chargeable_days INTEGER,
  open_ended_rental INTEGER,
  tag_list           TEXT,   -- JSON array
  custom_fields      TEXT,   -- JSON object

  -- Derived locally (never sent to Current RMS)
  is_work_order      INTEGER NOT NULL DEFAULT 0,  -- state = Order(3)
  duration_minutes   REAL,                        -- ends_at - starts_at
  duration_available INTEGER NOT NULL DEFAULT 0,
  -- 1 once the sync has actually requested this opportunity's line items.
  -- The list endpoint does not return items (Opportunity V2.1), and the sync
  -- only pulls them for Work Orders / recently-starting opportunities, so
  -- "no rows in opportunity_items" would otherwise be indistinguishable from
  -- "never looked". Monitoring rules need that difference to report
  -- product conditions as *unavailable* rather than as a false negative.
  items_fetched      INTEGER NOT NULL DEFAULT 0,
  first_seen_at      TEXT NOT NULL,
  last_seen_at       TEXT NOT NULL,
  crm_created_at     TEXT,
  crm_updated_at     TEXT,

  raw                TEXT NOT NULL,
  synced_at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_opps_starts      ON opportunities(starts_at);
CREATE INDEX IF NOT EXISTS idx_opps_ends        ON opportunities(ends_at);
CREATE INDEX IF NOT EXISTS idx_opps_state       ON opportunities(state);
CREATE INDEX IF NOT EXISTS idx_opps_status      ON opportunities(status);
CREATE INDEX IF NOT EXISTS idx_opps_work_order  ON opportunities(is_work_order, starts_at);
CREATE INDEX IF NOT EXISTS idx_opps_member      ON opportunities(member_id);
CREATE INDEX IF NOT EXISTS idx_opps_project     ON opportunities(project_id);
CREATE INDEX IF NOT EXISTS idx_opps_updated     ON opportunities(crm_updated_at);
CREATE INDEX IF NOT EXISTS idx_opps_subject     ON opportunities(subject);
CREATE INDEX IF NOT EXISTS idx_opps_number      ON opportunities(number);

-- ---------------------------------------------------------------------
-- Opportunity line items (the bridge to Products / Product Groups)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS opportunity_items (
  id               INTEGER PRIMARY KEY,
  opportunity_id   INTEGER NOT NULL,
  item_id          INTEGER,      -- polymorphic target id (Product / Service)
  item_type        TEXT,         -- e.g. 'Product', 'Service'
  name             TEXT,
  transaction_type TEXT,
  quantity         REAL,
  price            REAL,
  charge_total     REAL,
  starts_at        TEXT,
  ends_at          TEXT,
  chargeable_days  REAL,
  description      TEXT,
  status           INTEGER,
  status_name      TEXT,
  path             TEXT,         -- tree position, e.g. '1/4'
  is_group         INTEGER NOT NULL DEFAULT 0,
  is_subtotal      INTEGER NOT NULL DEFAULT 0,
  is_accessory     INTEGER NOT NULL DEFAULT 0,
  has_shortage     INTEGER,
  -- Resolved during sync so group queries never need a join back to products
  product_id       INTEGER,
  product_group_id INTEGER,
  raw              TEXT NOT NULL,
  synced_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_items_opportunity ON opportunity_items(opportunity_id);
CREATE INDEX IF NOT EXISTS idx_items_product     ON opportunity_items(product_id);
CREATE INDEX IF NOT EXISTS idx_items_group       ON opportunity_items(product_group_id);
-- Covering indexes: rows carry the full raw payload (the table is ~2 GB), so
-- these let the hot queries read the index alone instead of scanning rows.
--   department filter (auth/scope.ts): 1.9 s -> ~60 ms
--   product usage rebuild (sync/engine.ts): 2.6 s -> ~100 ms
CREATE INDEX IF NOT EXISTS idx_items_type_cover   ON opportunity_items(item_type, product_id, product_group_id, opportunity_id);
CREATE INDEX IF NOT EXISTS idx_items_product_cover ON opportunity_items(product_id, opportunity_id);
--   rule evaluation (monitoring/rules.ts loadDataset): every column it reads
CREATE INDEX IF NOT EXISTS idx_items_rules_cover  ON opportunity_items(opportunity_id, id, item_id, item_type, product_id, product_group_id, is_group, is_subtotal, name);
--   sales by product group (api/sales.ts): line values per job and group
CREATE INDEX IF NOT EXISTS idx_items_sales_cover  ON opportunity_items(item_type, opportunity_id, product_id, product_group_id, is_group, is_subtotal, charge_total);
-- Product list display columns, so reading the catalogue never walks the
-- large raw payloads (several of these columns sit after raw in the table).
CREATE INDEX IF NOT EXISTS idx_products_display ON products(id, name, description, barcode, active, allowed_stock_type, stock_method, stock_method_name, stock_type_name, product_group_id, replacement_charge, weight, tag_list, icon_url);

-- ---------------------------------------------------------------------
-- Activities (diary tasks — retained for scheduling context)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS activities (
  id                 INTEGER PRIMARY KEY,
  subject            TEXT,
  description        TEXT,
  location           TEXT,
  regarding_id       INTEGER,
  regarding_type     TEXT,
  starts_at          TEXT,
  ends_at            TEXT,
  duration_minutes   REAL,
  priority           INTEGER,
  activity_type_name TEXT,
  activity_status_name TEXT,
  completed          INTEGER,
  owned_by           INTEGER,
  raw                TEXT NOT NULL,
  synced_at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activities_regarding ON activities(regarding_type, regarding_id);
CREATE INDEX IF NOT EXISTS idx_activities_starts    ON activities(starts_at);

-- ---------------------------------------------------------------------
-- Monitoring rules
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS monitoring_rules (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  name                TEXT NOT NULL,
  description         TEXT,
  conditions          TEXT NOT NULL,   -- JSON condition tree
  logic               TEXT NOT NULL DEFAULT 'AND',  -- AND | OR at the root
  date_scope          TEXT NOT NULL DEFAULT 'all',
  date_from           TEXT,
  date_to             TEXT,
  active              INTEGER NOT NULL DEFAULT 1,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  last_evaluated_at   TEXT,
  last_match_count    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS rule_matches (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id         INTEGER NOT NULL,
  opportunity_id  INTEGER NOT NULL,
  first_seen_at   TEXT NOT NULL,
  last_seen_at    TEXT NOT NULL,
  notified        INTEGER NOT NULL DEFAULT 0,
  notified_at     TEXT,
  UNIQUE (rule_id, opportunity_id),
  FOREIGN KEY (rule_id) REFERENCES monitoring_rules(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_rule_matches_rule ON rule_matches(rule_id);
CREATE INDEX IF NOT EXISTS idx_rule_matches_opportunity ON rule_matches(opportunity_id);

-- ---------------------------------------------------------------------
-- Notifications (only created when a rule's match set actually CHANGES)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS notifications (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id         INTEGER,
  opportunity_id  INTEGER,
  opportunity_ids TEXT,
  type            TEXT NOT NULL,
    -- rule_new_match | rule_no_longer_matching | sync_error | sync_success
  title           TEXT NOT NULL,
  body            TEXT,
  read            INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_read    ON notifications(read, created_at DESC);

-- ---------------------------------------------------------------------
-- Saved filter combinations
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS saved_filters (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  scope      TEXT NOT NULL,      -- opportunities | work_orders | upcoming
  conditions TEXT NOT NULL,      -- JSON
  created_at TEXT NOT NULL
);

-- ---------------------------------------------------------------------
-- App settings (sync interval, last successful sync, timezone)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- Authentication & authorisation
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  email        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name         TEXT,
  avatar_url   TEXT,
  password_hash TEXT,
  provider     TEXT NOT NULL DEFAULT 'password',  -- password | microsoft | google
  provider_id  TEXT,
  role         TEXT NOT NULL DEFAULT 'viewer',    -- super_admin | admin | viewer
  custom_role_id INTEGER,
  status       TEXT NOT NULL DEFAULT 'pending',   -- pending | approved | rejected
  created_at   TEXT NOT NULL,
  approved_at  TEXT,
  approved_by  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- Admin-defined roles with per-role data visibility.
CREATE TABLE IF NOT EXISTS custom_roles (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT,
  permissions TEXT NOT NULL,   -- JSON: valueVisibility, quotationVisibility, productGroupIds
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- Column visibility is a per-user preference, stored locally by the browser;
-- no server schema is needed for it.
`;

/** Tables that are fully replaced entity-by-entity during a sync. */
export const ENTITY_TABLES = [
  "opportunities",
  "opportunity_items",
  "products",
  "product_groups",
  "members",
  "projects",
  "activities",
] as const;

export type EntityTable = (typeof ENTITY_TABLES)[number];
