# Current RMS Monitoring & Operations Dashboard — Agent Handoff Report

> Purpose of this document: a complete, self-contained context dump of the
> Current RMS Monitoring & Operations Dashboard project so that another AI
> agent model can pick up the work, understand the architecture, and continue
> without re-deriving context.

---

## 1. Project snapshot

- **Product:** Read-only “Current RMS Monitoring & Operations Dashboard”.
- **Goal:** Give internal ops teams a monitoring + operations view of their
  Current RMS CRM (opportunities / work orders / jobs / products / rules) backed
  by a local sync copy. **Never write back to Current RMS.**
- **Business rules encoded in the product:**
  - A **Work Order ≡ Opportunity with `state === 3`** (Order state).
  - States: 0 Inquiry, 1 Draft, 2 Quotation, 3 Order.
  - Statuses: 0 Open, 1 Provisional, 5 Reserved, 20 Active, 40 Completed, 50
    Canceled, 60 Lost, 70 Dead, 80 Postponed.
  - Product groups derived via `opportunity_items.item_id → products.product_group_id`.

## 2. Tech stack

| Layer | Stack |
|---|---|
| Frontend | React + TypeScript + Vite, Tailwind CSS, shadcn-style components (local), Recharts, lucide-style icons (local), no backend proxy secrets |
| Backend | Node + TypeScript + Express |
| Storage | SQLite via built-in `node:sqlite` (`DatabaseSync`) — local file `data/currentrms-ops.sqlite` |
| External | Current RMS REST API (GET-only transport) |

## 3. Hard constraints (must never break)

1. **Read-only vs Current RMS:** `server/src/crm/http.ts` exposes GET only.
   POST/PUT/PATCH/DELETE in the API only touch the **local** SQLite DB or
   trigger a **local sync pull**. This is enforced structurally.
2. **Credentials:** only server `.env`; never sent to frontend.
3. **No invented fields/endpoints:** if data is unavailable, show
   “unavailable” — never fabricate.

## 4. Current feature state (as of latest session)

### 4.1 Sync
- Two-phase design:
  - Routine: `RECENT_LOOKBACK_MUTES` env (`RECENT_LOOKBACK_MONTHS`, default **2**) rolling window.
  - Historical backfill: `HISTORY_MONTHS` (default **120**) via
    `POST /api/sync/backfill`, `mode: "backfill"`.
- Scheduler every `SYNC_INTERVAL_MINUTES` (15) via `server/src/sync/engine.ts`.
- `sync_runs` tracks `pages_fetched`, `records_seen`, `records_upserted`,
  `total_pages`, `total_records`, duration, error; `GET /api/sync/status` computes `percent`.

### 4.2 Data display / dates
- Stored as raw UTC ISO strings; displayed as **DD/MM/YYYY HH:MM** in
  `CURRENT_RMS_TIME_ZONE` (Asia/Dubai) via `Intl.DateTimeFormat`.
- Filters compare **calendar days** via `dayKey` / `inDayRange` /
  `displayDateTime` in `server/src/domain/display.ts`.

### 4.3 Dashboard
- Time scopes: `all`, `today`, `tomorrow`, `next_7_days`, `next_30_days`,
  **`this_month`** (added last session), `this_week`, `next_week`,
  `this_year`, plus custom `from`/`to`.
- Charts: Opportunities by state; Jobs by delivery country (now **bar chart, top 8 + list**); Jobs by month; Upcoming next.
- KPIs: total opportunities, active, work orders, upcoming jobs, total active
  value (admin-gated), average duration, duration unavailable.

### 4.4 Auth & permissions (UPDATED last session)
- Local users table: `users` (id, email, name, avatar_url, provider, role,
  `custom_role_id`, status, created_at, approved_at) + `sessions`.
- Built-ins: `super_admin`, `admin`, `viewer`.
- Custom roles: new `custom_roles` table (id, name, description, permissions
  JSON, created_at, updated_at); users may point to one via `custom_role_id`.
- Permission shape (`RolePermissions`):
  - `valueVisibility: boolean`
  - `quotationVisibility: boolean`
  - `productGroupIds: number[] | null` (null = all)
  - `manageRules: boolean`
- Helpers in `server/src/auth/index.ts`:
  - `effectivePermissions(user)`
  - `allowedProductGroups(user)`
  - `allowedStates(user)` (super admin sees 0–3; others 3 by default; quotations
    if `include_quotations` setting OR role allows)
  - `hidePrices(value, user)`
  - `scopeRows(rows, user)`
- New endpoints: `GET/POST/PUT/DELETE /api/auth/admin/roles`, plus
  `POST /api/auth/admin/users/:id/role` now accepts `{ role, customRoleId }`.

### 4.5 Department isolation (NEW last session)
- Enforced in API responses:
  - opportunities lists (`allOpportunities`),
  - `/api/products` (allowed groups),
  - `/api/product-groups` (allowed groups),
  - `/api/products/:id/jobs` (allowed groups),
  - `/api/opportunities/:id` items,
  - `/api/filters` (states + groups),
  - rules evaluation (`loadDataset({ allowedStates, allowedProductGroups })`).
- Text / ungrouped line items remain visible.

### 4.6 Frontend
- Pages/nav: Dashboard, Opportunities, Work Orders, Upcoming Jobs, Product
  Monitoring, Product Groups, Monitoring Rules, Notifications, Sync Logs,
  Settings, Admin.
- `web/src/DataTable.tsx`: unified table (sort, per-tableId localStorage
  persistence, column picker with reorder, skeleton/empty/pagination, row
  checkbox + header select-all + Rows 25/50/100/Full).
- `web/src/DateRange.tsx`: staged draft + Apply/Clear, dual-month calendar
  picker via portal, outside-click/Escape discard.
- `web/src/hooks.ts`: `useLoad` stale-while-revalidate.
- `web/src/Skeleton.tsx`, `web/src/Toggle.tsx`, `web/src/types.ts`.
- Admin page now includes Custom roles management UI.

## 5. API endpoint inventory (server/src/api/routes.ts, auth in authRoutes.ts)

Public/health: `GET /health`.
Auth: `GET /api/auth/providers`, `POST /api/auth/login`,
`POST /api/auth/logout`, `GET /api/auth/me`, admin:
`GET /api/auth/admin/users`, `POST /api/auth/admin/users`,
`POST /api/auth/admin/users/:id/approve|reject|role`, `DELETE /api/auth/admin/users/:id`,
`GET|POST /api/auth/admin/roles`, `PUT|DELETE /api/auth/admin/roles/:id`,
`GET|PUT /api/auth/admin/settings`.
Data: `GET /api/meta`, `GET /api/settings`, `GET /api/filters`, `POST /api/sync`,
`POST /api/sync/backfill`, `GET /api/sync/status`, `GET /api/sync/runs`,
`GET /api/errors`, `GET /api/dashboard`, `GET /api/opportunities`,
`GET /api/opportunities/:id`, `GET /api/work-orders`, `GET /api/upcoming`,
`GET /api/products`, `GET /api/products/:id/image`, `GET /api/products/:id/jobs`,
`GET /api/product-groups`, `GET /api/rules`, `POST /api/rules`,
`GET|PUT|DELETE /api/rules/:id`, `POST /api/rules/:id/evaluate`,
`POST /api/rules/evaluate-all`, `GET /api/rules/:id/matches`,
`GET /api/rules/:id/matches/detail`, `GET /api/rules/:id/preview`,
`GET /api/notifications`, `POST /api/notifications/:id/read`,
`POST /api/notifications/read-all`, `DELETE /api/notifications/:id`.

## 6. Local DB tables (SQLite)

`users`, `sessions`, `opportunities`, `opportunity_items`, `products`,
`product_groups`, `members`, `projects`, `activities`, `monitoring_rules`,
`rule_matches`, `notifications`, `sync_runs`, `api_errors`, `app_settings`,
`product_usage`, **`custom_roles`** (new).

## 7. Testing & verification commands

- `npm run typecheck` (server + web), `npm run build`, `npm test -w server`
  (164 unit tests green).
- UI/UX, security, transport, smoke suites exist in `server/tests/`.
- Browser console should stay error-free; dev servers: API `http://localhost:4000`,
  web dev `https://localhost:5173` / LAN `https://192.168.10.8:5173`; API also
  serves built web on `:4000`.

## 8. Operational state / credentials

- Super admin: `admin@currentrms.local` / `Admin@23` (hash synced from `.env`;
  `npm run admin:reset-password -w server`).
- Env keys: `RECENT_LOOKBACK_MONTHS`, `HISTORY_MONTHS`, `SYNC_MAX_PAGES`,
  `SYNC_INTERVAL_MINUTES`, `CURRENT_RMS_TIME_ZONE`, `SUPER_ADMIN_EMAIL`,
  `SUPER_ADMIN_PASSWORD`, etc.
- Live API state at last check: connected, tz Asia/Dubai, counts
  opportunities 11481 / products 8728 / groups 19 / rules 9 / notifications 48.

## 9. Known issues / pending

- Browser tool intermittently returned 502/blank pages (proxy/tunnel); API and
  build were verified via HTTP instead.
- Backfill/scheduler completion to be monitored.

## 10. Recommended next steps

- Confirm backfill completion / DB state.
- Decide final retention (yearly vs all-time).
- Assign custom roles in Admin UI and verify department isolation live.
- Switch default dashboard view to “This year” / “This month”.
