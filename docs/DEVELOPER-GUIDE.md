# Developer Guide — Current RMS Monitoring & Operations Dashboard

A guide for developers working on this web app: what the stack is, how each
subsystem is designed, where the code lives, and **why** decisions were made.

For end-user instructions see [`USER-GUIDE.md`](./USER-GUIDE.md). For the
authoritative Current RMS API contract see `current-rms-api-reference.txt` and
`current-rms-api-guide-getting-started.txt` in this folder (extracted from the
official API Guide supplied with the project).

---

## 1. Product principles

These non-negotiables shape nearly every design decision:

| Principle | Consequence in code |
|---|---|
| **Read-only with respect to Current RMS** | `crm/http.ts` exposes `get()` only. There is no POST/PUT/PATCH/DELETE helper anywhere in the CRM client, so a write-back cannot be introduced by misconfiguration. |
| **Never invent data** | Conditions return a third outcome, `unavailable`, when dates or line items are missing. The UI surfaces it instead of guessing. |
| **Credentials never reach the browser** | Keys live in root `.env`, read only by `server/src/config.ts`. The frontend talks only to `/api/*`. |
| **Local-first, API-light** | Data is synced into SQLite; dashboards, charts and rules evaluate locally. Line-item sync is incremental. |
| **Bounded, committed scope** | The sync filter combines `starts_at_gteq` with `state_in=[2,3]` (verified: 4,746 → 4,590 rows before local work). Drafts/Enquiries are not committed work and are pruned locally on every run. |

---

## 2. Stack

### Backend (`server/`)

| Concern | Choice | Reason |
|---|---|---|
| Runtime | Node 22.16+ | Built-in `node:sqlite`; no native build step on Windows |
| Language | TypeScript (strict, `NodeNext`) | Typed API payloads and condition trees |
| HTTP | Express 4 + cors | Small, predictable surface |
| Storage | `node:sqlite` (SQLite, WAL) | Zero dependencies, single-file local DB |
| Auth | Custom sessions + `@clerk/backend` | Local super admin + optional hosted Clerk SSO |
| TLS | `selfsigned` | Local HTTPS for OAuth callbacks and Vite dev server |
| Tests | `node:test` + `tsx` | No extra test framework |

### Frontend (`web/`)

| Concern | Choice | Reason |
|---|---|---|
| Build/dev | Vite 6 | Fast HMR; proxies `/api` to the backend |
| UI | React 18 + TypeScript | Component model fits tables/panels |
| Charts | Recharts | Declarative bar/pie charts |
| SSO UI | `@clerk/react` | Hosted sign-in modal and session hook |
| Styling | Hand-written CSS with variables | Full control of light/dark themes without a utility framework |

### Workspace

Root `package.json` defines npm workspaces `server` and `web`, with
`concurrently` for `npm run dev`. `.env` lives at the workspace root; Vite's
`envDir` points there too.

---

## 3. Repository map

```
server/src/
  config.ts              env parsing, publicConfig(), auth/TLS settings
  index.ts               Express app, auth middleware, HTTP + HTTPS listeners, scheduler
  index.api.ts           (empty legacy placeholder — safe to delete)
  api/
    routes.ts            all dashboard/opportunity/rule/sync/settings endpoints
    authRoutes.ts        login, OAuth callbacks, admin user CRUD, global switches
    sales.ts             GET /api/sales/summary (Sales module)
  auth/index.ts          password hashing, sessions, Clerk verification, roles, scoping, price masking
  crm/
    http.ts              GET-only transport, semaphore, rolling limiter, retry/backoff
    client.ts            typed endpoints, fetchPage(), paginate()
    errors.ts            CrmApiError + status classification
    types.ts             API payload shapes, state/status constants
  domain/
    duration.ts          parseInstant, timezone helpers, scopes, bucketKey
    workOrder.ts         Work Order definition, scheduler stages, duration evaluation
    itemTree.ts          title-group tree + product-group rollup
  db/
    schema.ts            full SQLite schema
    index.ts             getDb(), migrate(), run/get/all/upsert, settings
    notifications.ts     internal notification writes
  monitoring/
    conditions.ts        condition tree types, validation, descriptions
    evaluate.ts          three-valued evaluator
    rules.ts             rule CRUD, dataset loading, match diffing, notifications
  sync/
    engine.ts            sync order, window, incremental item sync, scheduler, prune
    repository.ts        payload → row transforms, product-group resolution
  cli/                   cert generation, migrate, one-off sync, backup (VACUUM INTO)

deploy/                  install / update / uninstall scripts for the office server

web/src/
  main.tsx               mounts App or ClerkGate (or Clerk-free /local-login)
  App.tsx                app shell, pages, auth gate, theme + values toggles
  Login.tsx              Clerk-first login + email/password route
  ClerkGate.tsx          bridges Clerk session → local API, escape states
  ClerkErrorBoundary.tsx readable failure card if Clerk cannot initialise
  AdminPage.tsx          approvals, roles, local account creation, global switches
  RulesPage.tsx          templates, friendly builder, results drill-down
  SalesPage.tsx          Sales page + SalesSnapshot dashboard card (sales.css)
  Gantt.tsx              work order schedule on the Dashboard (gantt.css)
  OpportunityDetail.tsx  shared opportunity drawer
  experience/            splash + boot signal, shortcuts, toasts, welcome, back-to-top
  DataTable.tsx          per-user column visibility + click-to-sort
  types.ts               shared row types, date/money formatters
  api.ts                 fetch wrapper with bearer token
  Icon.tsx               inline SVG nav icons
  styles.css             theme variables, layout, components, animations
```

---

## 4. Backend design

### 4.1 Configuration (`config.ts`)

All secrets come from `.env` via `dotenv`. Key groups:

- CRM: `CURRENT_RMS_SUBDOMAIN`, `CURRENT_RMS_API_KEY`, base URL, time zone
- Sync: `SYNC_INTERVAL_MINUTES`, `SYNC_MAX_PAGES`, `LOOKBACK_MONTHS`
- Server: `PORT`, `DATABASE_PATH`
- Auth: `SUPER_ADMIN_EMAIL/PASSWORD`, `PUBLIC_BASE_URL`, `FRONTEND_BASE_URL`,
  `HTTPS_PORT`, `TLS_CERT_PATH/KEY_PATH`, Clerk keys, Microsoft/Google OAuth keys
- Frontend (shared): `VITE_API_BASE_URL=/api`, `VITE_CLERK_PUBLISHABLE_KEY`

`publicConfig()` deliberately returns only non-secret values for the `/api/meta`
endpoint.

### 4.2 CRM transport (`crm/http.ts`)

- A `Semaphore` caps concurrency at 5.
- A `RateLimiter` keeps a rolling 60-request window with an injectable clock
  (`nowImpl`) so tests don't sleep for a minute.
- Retries: exponential backoff with jitter, max 4 attempts; 401/404 are not
  retried; 429 honours `X-RateLimit-Reset`.
- `AbortSignal.timeout()` per request; caller signals are combined via
  `AbortSignal.any()`.
- Only `get()` exists — this is the structural read-only guarantee.

### 4.3 Client and pagination (`crm/client.ts`)

Typed methods (`paginateOpportunities`, `getOpportunityItems`, …) wrap
`buildQueryString`, which serialises nested Ransack filters (`q[field_predicate]`)
and repeated `include[]` params.

Pagination stop conditions were a real bug source: `/opportunities` returns 25
rows/page even when 100 is requested, so comparing `items.length` with the
*requested* page size truncated the sync to one page. The loop now uses the
API-reported `meta.per_page`, and also stops when `fetched >= total_row_count`.

### 4.4 Domain logic

- **`duration.ts`** — parses Current RMS instant formats (UTC ISO with ms and
  the space-separated Liquid form), computes durations, and does timezone-aware
  calendar maths. `startOfDay` uses a wall-clock correction loop so DST
  boundaries work.
- **`workOrder.ts`** — a Work Order is an Opportunity with `state === 3`
  (Order); Current RMS has no Work Order entity. `evaluateDuration` handles
  `total` (`starts_at→ends_at`) or the nine extended-scheduler stages with
  `any`/`all` quantifiers.
- **`itemTree.ts`** — Current RMS line items carry a zero-padded `path`
  (`0001`, `0001-0002`, …). Heading rows have no `item_type`; product rows have
  `item_type === 'Product'`. The builder reconstructs the nested Title-group
  tree and a second view grouped by Product Group, with a separate **Text
  items** bucket so notes are never silently dropped.

### 4.5 Database (`db/`)

`SCHEMA_SQL` uses `CREATE TABLE IF NOT EXISTS`; `migrate()` always runs and
`ensureColumns()` adds columns introduced later (e.g. `items_fetched`,
`users.password_hash`). `upsert()` intersects input keys with actual table
columns, so new API fields can never crash a sync. Settings live in
`app_settings`; sync bookkeeping in `sync_runs`/`api_errors`.

`repository.ts` stores the API-supplied `stock_method_name` and
`allowed_stock_type_name` alongside the numeric codes, so the UI shows
"Bulk / Serialised / None" and "Rental / Sale / All" instead of 0/1/2. They are resolved during
sync via `opportunity_items.product_id → products.product_group_id`.

### 4.6 Sync engine (`sync/engine.ts`)

Order: product_groups → members → products → projects → opportunities →
opportunity_items → activities.

> Current behaviour (incremental sync with `updated_at_gteq` cursors, daily
> full sweep, 10-year history backfill) is described in
> `docs/AGENT-HANDOFF.md` §4.1; parts of the text below predate it.

Before each run `prepareLocalData()`:

1. Deletes opportunities (and their items) older than the window.
2. One-time `item_resolution_v2` reset, because heading/TextItem rows used to
   be stored as products.

Opportunities are pulled with `filtermode=all` plus `q[starts_at_gteq]` and
`include[]=member,owner,project` — the latter avoids a separate members
request for display names.

Line items are pulled only for Work Orders and jobs that have not started yet,
and only when `items_fetched = 0` or `crm_updated_at > last_seen_at`. Even an
empty response marks `items_fetched = 1`, which is what lets rules distinguish
"no items" from "never looked".

Progress is streamed into `sync_runs` during long pulls so the Logs page moves
in real time. The scheduler skips ticks while a run is in flight.

### 4.7 Monitoring engine (`monitoring/`)

**`conditions.ts`** defines an allow-listed node tree: `group` (nested AND/OR),
`field`, `date`, `duration`, `product`, `product_group`. `normaliseConditions()`
validates untrusted JSON, reports the exact JSON path on error, caps depth at 8
and group size at 50.

**`evaluate.ts`** implements three-valued logic:

- AND: any `not_matched` wins; otherwise any `unavailable` wins.
- OR: any `matched` wins; otherwise any `unavailable` wins.

Product-group name matching treats short acronyms (≤3 chars) as whole words so
"IT" no longer matches "Exhibitions", while longer terms still allow substrings
("light" → "Lighting").

**`rules.ts`** loads a dataset once (rows, items, products), evaluates each
active rule, diffs the match set against `rule_matches`, and emits notifications
only on changes. `loadDataset` accepts `allowedStates` so non-admin evaluations
never see non-Order opportunities. Ready-made templates are seeded once via
`seedDefaultRules()` guarded by a `defaults_seeded` setting.

### 4.8 Auth (`auth/index.ts`, `api/authRoutes.ts`)

- One super admin is bootstrapped from env with a scrypt password hash.
- Sessions are random tokens stored in `sessions` (7-day expiry).
- Microsoft/Google OAuth users are created as `pending`; the super admin
  approves them as Viewer or a custom role. The built-in `admin` role is no
  longer assignable.
- Custom-role permissions: `valueVisibility`, `quotationVisibility`,
  `productGroupIds`, `manageRules`, `salesAccess`. `canSeeSales` /
  `requireSales` gate the Sales module (super admin, or `salesAccess` +
  `valueVisibility`).
- Clerk is optional: `verifyToken` validates the Clerk JWT and maps the identity
  onto a local user. **Approval and roles remain local**, so no Clerk webhook or
  public tunnel is needed.
- `scopeRows()` restricts non-admins to state 3 unless `include_quotations` is
  enabled. `hidePrices()` recursively nulls money-like keys for non-admins when
  `hide_pricing` is on; `total`/`pagination` are deliberately not in that key
  set.

> Dev-instance limitation: Clerk development instances are localhost-bound and
> use third-party dev-browser cookies, so they cannot complete sign-in from
> another LAN device and have no allowed-origins UI. Other devices therefore use
> local accounts at `/local-login`, a route that never mounts Clerk (so its
> modal cannot cover the form).

### 4.9 REST API (`api/routes.ts`)

| Area | Endpoints |
|---|---|
| Health/meta | `GET /health`, `GET /api/meta`, `GET/PUT /api/settings` |
| Auth | `/api/auth/login`, `/auth/logout`, `/auth/me`, `/auth/providers`, `/auth/oauth/:provider[/callback]`, `/auth/admin/users` (POST/GET), `/:id/approve`, `/:id/reject`, `/:id/role`, DELETE, `/auth/admin/settings` |
| Sync | `POST /api/sync` (supports `?maxPages`, `?entities=`), `GET /sync/runs`, `GET /errors` |
| Data | `GET /dashboard`, `/opportunities`, `/opportunities/:id`, `/work-orders`, `/upcoming`, `/products`, `/product-groups` |
| Rules | `GET/POST /rules`, `/rules/:id` GET/PUT/DELETE, `POST /rules/:id/evaluate`, `POST /rules/evaluate-all`, `/rules/:id/matches`, `/rules/:id/matches/detail`, `/rules/:id/preview` |
| Notifications | `GET /notifications`, `/notifications/unread-count`, `POST /notifications/:id/read`, `/read-all`, DELETE |
| Schedule / Sales | `GET /gantt`, `GET /sales/summary` |

`/api/filters` returns distinct stages, statuses, countries and owners for the
filter bars on Opportunities / Work Orders. `/api/products/:id/jobs` lists the
opportunities that use a given product (with quantity and delivery country),
which is the drill-down behind Product Monitoring. Rule
mutations additionally require `admin` or `super_admin`.

`OPP_QUERY` joins `members` on `venue_id` and uses `json_extract` on
`primary_address` to derive `delivery_country`, `country_code` and `currency`
(AED/SAR/BHD/QAR/… with a code-based fallback table).

### 4.10 Entry point (`index.ts`)

Creates the schema, bootstraps the admin, seeds rules, mounts CORS/JSON/auth,
starts the HTTP listener on `PORT`, an optional HTTPS listener on `HTTPS_PORT`
using the local certificate, and the sync scheduler. In production it also
serves `web/dist`.

---

## 5. Frontend design

### 5.1 Boot and auth routing (`main.tsx`)

Three mount paths:

1. `/local-login` → `<App localOnly />` with **no ClerkProvider**.
2. Normal path with `VITE_CLERK_PUBLISHABLE_KEY` → `<ClerkErrorBoundary><ClerkProvider><ClerkGate/></…>`.
3. No key → `<App />`.

`ClerkGate` bridges `useAuth().getToken()` into localStorage and renders `App`;
every failure state has an escape hatch, and `?reset=1` clears the session and
the URL hash.

### 5.2 API client (`api.ts`)

`BASE = import.meta.env.VITE_API_BASE_URL || '/api'`. Because it is a relative
path, the browser always calls the origin it loaded from; Vite proxies `/api`
to `localhost:4000` on the host. Adding a bearer token from localStorage on
every request keeps auth transport uniform.

### 5.3 App shell (`App.tsx`)

- Dark navy sidebar, light content area, white cards (dark theme mirrors this).
- Theme and money-visibility flags persist in localStorage and are applied via
  `document.documentElement.dataset.theme`.
- Nav icons are inline SVGs from `Icon.tsx`.
- Role gates: Admin nav item and value toggles appear only for super admin;
  opportunity ID columns only for admin/super admin.

### 5.4 DataTable (`DataTable.tsx`)

One component powers every table. It owns:

- **Column visibility** — checkbox menu, per-table localStorage key
  (`currentrms.columns.<tableId>`).
- **Sorting** — clicking a header cycles asc → desc → unsorted, comparing raw
  values numerically or via `localeCompare`.
- **Pagination** — delegates page changes to the caller.
- **Empty state** — consistent "◌" card.

`showPicker={false}` is used for the dashboard's compact upcoming list.

### 5.5 Pages

- **Dashboard** — timeframe selector (default `this_year`), KPI cards, value
  by currency, work order schedule (Gantt), Sales snapshot, charts by state,
  month and country, and a compact upcoming table. Status is not used anywhere.
- **Sales** — see `docs/AGENT-HANDOFF.md` §4.9.
- **Opportunities / Work Orders / Upcoming** — search, filters, common
  opportunity columns, venue/country/setup-date/owner columns, currency
  derived per row, CSV export, click a row for the detail drawer.
- **Product Monitoring** — full product grid with usage counts (`times_used`,
  `recent_jobs`, `last_used_at`) plus optional detail columns and a column
  picker.
- **Product Groups** — group-level product and line-item counts.
- **Monitoring Rules** — ready-made template cards, a plain-English builder,
  rule list with Run/Enable/Delete, and a results panel with its own timeframe.
  Clicking a result opens a right-hand `Drawer` (`Drawer.tsx`) with the
  Title-group tree and Product-group rollup, with quantities and Text items —
  and no monetary figures.
- **`Drawer.tsx`** — shared slide-over panel with backdrop, Escape-to-close,
  scroll lock and reduced-motion support; replaces inline expansions so detail
  never pushes content below the fold.
- **Notifications / Sync Logs / Settings / Admin** — operational pages as
  described in the user guide.

### 5.6 Styling

`styles.css` defines CSS variables in `:root` and overrides under
`[data-theme="dark"]`. Animations are restrained: card fade/slide-in, floating
background orbs on auth screens, a button sheen, and focus rings; all are
disabled under `prefers-reduced-motion`.

---

## 6. Data flow

```
Current RMS REST API (GET only)
        │  rate-limited, retried
        ▼
sync/engine ── transforms ──► SQLite (opportunities, items, products, …)
        │
        ├──► REST API (/api/*) ──► React pages (auth + scoping + price masking)
        └──► monitoring engine ──► rule_matches + notifications
```

---

## 7. Key design decisions

| Decision | Why |
|---|---|
| SQLite via `node:sqlite` | No PostgreSQL/Docker available on target machine; zero native compilation |
| Two-month sync window | Account has 64k opportunities; the API filter cuts it to ~4.7k before local work |
| Incremental item sync | Items require one request per opportunity; re-fetching all every 15 min would blow the rate limit |
| Three-valued evaluation | An alert must not silently treat missing data as a match or a non-match |
| Product groups derived | Current RMS attaches groups to products, never to opportunities |
| Work Order = state 3 | Current RMS has no Work Order entity (verified against the API reference) |
| Local approval on top of Clerk | Keeps the approval/role workflow without needing Clerk webhooks or a public URL |
| HTTPS for Vite on LAN | Clerk needs a secure context; plain HTTP on an IP cannot store its cookie |
| Relative `/api` | Absolute `localhost` breaks on other devices |

---

## 8. Development workflow

```powershell
npm install                       # one time
npm run dev                       # server + web together
npm run typecheck                 # both workspaces
npm run test                      # 189 backend tests
npm run backup                    # database backup into backups/
npm run build                     # compile server, bundle web
npm run db:migrate                # apply schema
npm run cert:generate             # regenerate local TLS certificate
npm run sync                      # one-off full sync
```

Useful env overrides for development:

```env
SYNC_MAX_PAGES=200        # pages per entity per run
LOOKBACK_MONTHS=2         # monitoring window
SYNC_INTERVAL_MINUTES=15
```

`POST /api/sync?maxPages=5&entities=product_groups,products,opportunities`
gives a quick partial pull instead of a full run.

---

## 9. Testing

`node --import tsx --test "src/**/*.test.ts"` covers:

- HTTP auth headers, error classification, retries, rate limiting (injected clock)
- Date/DST helpers, duration maths, Work Order definition
- Condition validation, three-valued evaluation, item-tree grouping

Tests use injected clocks and in-memory data where possible; they never call
Current RMS.

---

## 10. Extending the app

- **New condition type** — add the node interface + validation in
  `monitoring/conditions.ts`, a branch in `evaluate.ts`, a template/builder
  option in `web/src/RulesPage.tsx`, and a test.
- **New opportunity column** — add it to `OPP_COLS` in `api/routes.ts`, to the
  `Opportunity` type in `web/src/types.ts`, and to `opportunityColumns()` in
  `App.tsx` (mark `optional: true` to hide by default).
- **New chart** — extend the `charts` block of `/api/dashboard` and add a
  Recharts component in `DashboardPage`.
- **New role permission** — follow `salesAccess`: add it to
  `RolePermissions`, `BUILTIN_PERMISSIONS` and `parsePermissions`
  (`auth/index.ts`), `validatePermissions` (`authRoutes.ts`), a guard like
  `requireSales`, the Admin role form + chip, and the frontend gate.
- **Production / office server** — `npm run build` then
  `node server/dist/index.js` serves API and web together;
  `deploy/install-server.ps1` sets it up as a boot-time scheduled task with
  nightly backups (see `docs/DEPLOY-OFFICE-SERVER.md`).

---

## 11. Known limitations / troubleshooting

- Clerk dev instances cannot authenticate LAN devices; use local accounts at
  `/local-login`. A paid production instance with a real domain would remove
  this restriction.
- `items_fetched = 0` makes product conditions `unavailable` — that is
  intentional, not a bug. Run a sync.
- A large first sync takes minutes; progress is visible in Synchronization Logs.
- `src/index.api.ts` is an empty leftover file; it is not imported.
- If an IP changes, regenerate the certificate (`npm run cert:generate`),
  restart both servers, and update each device's `trust-cert.cmd` install.
