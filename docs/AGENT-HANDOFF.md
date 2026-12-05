# Current RMS Monitoring & Operations Dashboard — Agent Handoff Report

> Purpose of this document: a complete, self-contained context dump of the
> Current RMS Monitoring & Operations Dashboard project so that another AI
> agent model can pick up the work, understand the architecture, and continue
> without re-deriving context.
>
> Last updated: **2026-12-05**. Section 12 lists everything changed since
> 2026-12-02 (incremental sync, look and feel, Sales module, office-server
> deployment kit); sections 4–9 already reflect it.

---

## 1. Project snapshot

- **Product:** Read-only “Current RMS Monitoring & Operations Dashboard”.
- **Goal:** Give internal ops teams a monitoring + operations view of their
  Current RMS CRM (opportunities / work orders / jobs / products / rules) backed
  by a local sync copy. **Never write back to Current RMS.**
- **Business rules encoded in the product:**
  - A **Work Order ≡ Opportunity with `state === 3`** (Order state).
  - States: 0 Inquiry, 1 Draft, 2 Quotation, 3 Order. Only 2 and 3 are synced.
  - **Opportunity `status` (Open / Provisional / Reserved / …) is NOT reliable**
    in this Current RMS account: every synced job is Open/Provisional/Reserved,
    even 2024 jobs; none are Completed/Cancelled/Lost/Dead. The product owner
    confirmed status is not used properly, so **the app no longer uses status
    for any KPI, filter, column or exclusion** — split by `state` only. The
    column is still stored; don't build features on it.
  - Product groups derived via `opportunity_items` → `products.product_group_id`
    (falling back to the item's own `product_group_id`).

## 2. Tech stack

| Layer | Stack |
|---|---|
| Frontend | React + TypeScript + Vite, plain CSS (`web/src/*.css`, theme tokens on `:root` / `[data-theme="dark"]`), Recharts, local icons; Clerk (`@clerk/react`) optional |
| Backend | Node + TypeScript + Express (`tsx watch` in dev) |
| Storage | SQLite via built-in `node:sqlite` (`DatabaseSync`) — local file `data/currentrms-ops.sqlite` |
| External | Current RMS REST API (GET-only transport) |

## 3. Hard constraints (must never break)

1. **Read-only vs Current RMS:** `server/src/crm/http.ts` exposes GET only.
   POST/PUT/PATCH/DELETE in the API only touch the **local** SQLite DB or
   trigger a **local sync pull**. This is enforced structurally.
2. **Credentials:** only server `.env`; never sent to frontend.
3. **No invented fields/endpoints:** if data is unavailable, show
   “unavailable” — never fabricate.
4. **Never return `raw` columns to the client.** `opportunities.raw` and
   `opportunity_items.raw` hold the full Current RMS payload as a JSON
   *string*; `hidePrices` blanks named keys only and cannot see inside it, so
   returning `raw` leaks prices to users without value permission. Select
   explicit columns (see `OPP_COLS` and `visibleItems` in `routes.ts`).

## 4. Current feature state

### 4.1 Sync
- Two-phase design:
  - Routine: `RECENT_LOOKBACK_MONTHS` (default **2**) rolling window.
  - Historical backfill: `HISTORY_MONTHS` (default **120**) via
    `POST /api/sync/backfill`; reruns automatically while
    `history_backfilled_months` < `HISTORY_MONTHS`.
- Scheduler every `SYNC_INTERVAL_MINUTES` (15) via `server/src/sync/engine.ts`;
  one lock inside `runSync`; `POST /sync` and `/sync/backfill` return 202 and
  run in the background. Leftover `running` rows become `interrupted` at startup.
- **Runs are long**: members ≈ 2.5 min, products ≈ 1.7 min, the opportunities
  phase can run > 1 h (1 300+ pages). In dev, every `tsx watch` restart
  interrupts the running sync — expect many `interrupted` rows during development.
- **Line items** are fetched per opportunity, newest first, `SYNC_ITEMS_PER_RUN`
  per run (default 1500). At last check only **3 990 of 32 587** jobs (≈12%)
  had items. Product usage, product-group rules and department-restricted views
  are partial until this reaches 100%; the UI shows a coverage note (§4.6).
- `sync_runs` tracks pages/records/totals/duration/error; `GET /api/sync/status`
  computes `percent`.
- **Incremental sync (2026-12-04):** members, products and opportunities
  fetch only records with `updated_at_gteq` the last run's start minus 10 min
  (cursors `sync_cursor_<entity>` / `sync_full_<entity>` in `app_settings`);
  a full sweep every `SYNC_FULL_SWEEP_HOURS` (24) catches deletions. Verified
  Current RMS honours the filter. Routine run 444 s → 5.6 s. Product groups,
  projects and activities stay full (small; filter unverified).
- **Backfill fix:** `history_backfilled_months` was missing, so every
  scheduled run was a full 10-year backfill (> 1 h, interrupted by every
  restart, never completing). Now derived from `history_backfilled_at`, and
  backfill mode widens only the jobs window.
- **Rules after sync:** run only when jobs or items actually changed.
  `loadDataset` treated an omitted `allowedProductGroups` as an empty
  allow-list, so the after-sync evaluation wiped every rule's matches; fixed
  (`== null`), regression test in `monitoring/dataset.test.ts`. Matches were
  rebuilt with the new `notify: false` option (no notification flood).
- Covering indexes on `opportunity_items` (`idx_items_type_cover`,
  `idx_items_product_cover`, `idx_items_rules_cover`): department filter 1.9 s
  → 60 ms, product usage 2.6 s → ~100 ms, rule data 3.7 s → 2.3 s, startup
  cache warm-up 15 s → ~1 s; `idx_items_sales_cover` was added for the Sales
  module's product-group values. The DB file is ~3.4 GB, mostly `raw` payloads.

### 4.2 Data display / dates
- Stored as raw UTC ISO strings; displayed as **DD/MM/YYYY HH:MM** in the
  operating timezone via `Intl.DateTimeFormat`.
- **`CURRENT_RMS_TIME_ZONE` is currently empty in `.env`**, so the server falls
  back to the machine zone (Asia/Dubai on this PC). Set it explicitly before
  deploying anywhere else.
- Filters compare **calendar days** via `dayKey` / `inDayRange` in
  `server/src/domain/display.ts`, built on `calendarDay` in `domain/duration.ts`.
- Performance-critical (§4.7): the Intl formatter, the resolved timezone and
  calendar days are cached in `duration.ts`.

### 4.3 Dashboard
- Time scopes: `all`, `today`, `tomorrow`, `next_7_days`, `next_30_days`,
  `this_month`, `this_week`, `next_week`, `this_year` (UI default), custom `from`/`to`.
- KPI tiles (counts by **state** only): Total opportunities, Work orders,
  Quotations, Upcoming jobs. (Removed: “Active” — always equal to total because
  status is unreliable — and “Average duration” — no data for any job.)
- **Value by currency** card (only for users who may see values): one row per
  currency, Work orders vs Quotations in compact form (exact value on hover),
  split bar, top 5 + “Show all”. Currencies are never added together. API field
  `kpis.valueByCurrency = { orders: [{currency,total}], quotations: [...] }`
  (replaces `activeValueByCurrency`; in `PRICE_KEYS`, so `null` for users
  without value permission). Users without value permission get the
  “Opportunities by state” chart in that slot instead.
- **Jobs by delivery country**: ranked list with bars, count and % (replaced the
  bar chart whose long labels overlapped).
- Jobs by month chart; “Coming up next” table (Stage chip instead of the old
  status dot; rows open the detail drawer).
- `kpis.itemsCoverage = { fetched, total }` drives the line-item coverage note.
- Date range label shown as DD/MM/YYYY.

### 4.4 Auth & permissions
- Local users table: `users` (id, email, name, avatar_url, provider, role,
  `custom_role_id`, status, created_at, approved_at) + `sessions`.
- **Access model (simplified this session):**
  - **Super Admin** = the owner only; never assignable.
  - **Viewer** = built-in read-only default.
  - **Custom roles** created by the super admin (`custom_roles` table).
  - The built-in `admin` role is **no longer assignable** anywhere (account
    creation, approval, role change). It still exists in the `Role` type and
    `BUILTIN_PERMISSIONS` for backward compatibility; no user currently has it.
- Permission shape (`RolePermissions`): `valueVisibility`, `quotationVisibility`,
  `productGroupIds: number[] | null` (null = all), `manageRules`,
  `salesAccess` (Sales module, §4.9; only effective together with
  `valueVisibility`).
- **New custom roles default to `valueVisibility: false` and
  `quotationVisibility: false`** (`DEFAULT_ROLE_PERMS` in `AdminPage.tsx`).
  Previously the form defaulted both to `true`, which silently granted values.
- **Precedence:** a role's own permission wins over the global Admin switches.
  `hide_pricing` (on) hides prices from everyone except the super admin and
  roles with `valueVisibility`; `include_quotations` (off) limits users to
  Orders unless their role has `quotationVisibility`. Admin UI wording now says so.
- Helpers in `server/src/auth/index.ts`: `effectivePermissions`,
  `allowedProductGroups`, `allowedStates`, `hidePrices`, `scopeRows`;
  visibility for opportunity endpoints comes from `server/src/auth/scope.ts`
  (`visibilityFor`).
- **Clerk tokens:** Clerk session JWTs live ~60 s. `web/src/api.ts` has
  `setTokenProvider()`; `ClerkGate.tsx` registers Clerk's `getToken` after
  sign-in so every request gets a current (auto-refreshed) token, and a 401 is
  retried once with `skipCache: true` before signing out. Local password
  sign-in uses long-lived opaque session tokens and no provider.

### 4.5 Department isolation
- Enforced in API responses: opportunity lists, `/api/products`,
  `/api/product-groups`, `/api/products/:id/jobs`, `/api/opportunities/:id`
  items, `/api/filters`, rule results, notifications (scoped per user).
- A restricted user sees an opportunity only if it has a synced product line
  from one of their groups — so isolation coverage depends on line-item sync
  coverage (§4.1).
- Text / ungrouped line items remain visible.

### 4.6 Frontend
- Pages/nav: Dashboard, **Sales** (only when `canSeeSales`, §4.9), Opportunities, Work Orders, Upcoming Jobs, Product
  Monitoring, Product Groups, Monitoring Rules, Notifications (red **unread
  badge**), Synchronization Logs, Settings, Admin (super admin only).
- `web/src/DataTable.tsx`: unified table (sort, per-tableId persistence, column
  picker, skeleton/empty/pagination, row selection, Rows 25/50/100/Full) plus:
  - `onRowClick` — clickable + keyboard-activatable rows (inputs/links/buttons
    inside a row keep their own behaviour);
  - `exportName` / `fetchAllForExport` — **Export CSV** of the visible columns
    for *all* rows matching the current filters (UTF-8 BOM for Excel/Arabic,
    CRLF, quoting, formula-injection guard). `ColumnDef.exportValue` overrides
    the exported value.
- `web/src/OpportunityDetail.tsx` (new): `OpportunityDrawer` / `DetailView`
  used everywhere a job is listed — facts (customer, stage, starts/ends, setup,
  show, de-rig, venue, owner, reference, value if allowed), line items by
  product group or title group, and **“Open in Current RMS ↗”**
  (`https://<subdomain>.current-rms.com/opportunities/<id>`, subdomain from
  `/api/meta`). `RulesPage.tsx` imports it instead of keeping its own copy.
- `web/src/CoverageNote.tsx` (new): line-item coverage note on Dashboard,
  Product Monitoring, Product Groups and Monitoring Rules; hides itself at 100%.
- Opportunities / Work Orders: default sort **“upcoming first”** (today and
  future soonest first, then past newest first; API `sort=upcoming`); clicking
  a column sorts normally and a third click returns to the default. Filters:
  stage, delivery country, owner, **product group** (API `group=<id>`), date range.
- Notifications page: each notice lists its jobs as clickable rows (opens the
  drawer); “No longer matching” notices hidden behind a toggle (preference
  stored per browser). Older notices without stored ids are resolved from the
  “Q012345 — subject” lines of their text.
- Admin: Access control (Viewer + custom roles in every role dropdown), Custom
  roles (own `role-form` layout, pill checkboxes per product group, Cancel while
  editing, **permission chips** on each role row), Global data visibility.
- Masked money renders “Hidden” (was `••••`). Sidebar footer shows “Super
  Admin” / “Custom role” / “Viewer”.
- Two local data hooks exist: `useLoad` in `App.tsx` and `useLoader` in
  `RulesPage.tsx` (besides the one in `hooks.ts`). Their `reload` is wrapped in
  `useCallback` — it is used in effect dependencies (Settings polling).

### 4.7 Performance (server)
- `cachedOpportunityRows()` in `routes.ts` keeps all opportunity rows in memory
  (frozen objects; callers must copy, never mutate). Change signal: a 2 ms
  query over `sync_runs` for `opportunities`, `members` and `opportunity_items`
  only; 5-min TTL safety net. **While a sync is running, rows are rebuilt at
  most every 30 s**; when it ends they refresh immediately.
- Measured: dashboard 7–8 s → ~0.1–0.2 s (≈0.85 s on a cold cache); upcoming
  2.3 s → ~45 ms; lists ~50–180 ms even during a sync.
- Root causes fixed: a new `Intl.DateTimeFormat` per row, `resolveTimeZone`
  hitting the OS lookup per row (empty `CURRENT_RMS_TIME_ZONE`), and reloading
  32k rows per request.
- `/api/meta` takes the opportunity count and `itemsCoverage` from the cache.
- **Department-restricted users**: `opportunityIdsForGroups` (`auth/scope.ts`)
  joined all ~360k line items on every request (~3 s). Cached per group set,
  invalidated by `sync_runs` for `opportunity_items` / `products`, ≤ every 30 s
  during a sync.
- **Clerk users**: `verifyClerkToken` called Clerk's API for the profile on
  every request (~300 ms). The JWT is still verified every time; the
  Clerk-subject → local-user mapping is cached for 5 min (role/status always
  re-read locally).
- `warmCaches()` (routes.ts) fills the opportunity cache and every custom
  role's group set ~0.5 s after the server starts listening (~6–7 s, logged as `[cache] warmed`).
- Restricted Clerk user, measured: dashboard 9.9 s → 0.11 s, lists 6.5 s →
  0.06 s, `/auth/me` 343 ms → 37 ms.

### 4.8 Work order schedule (Gantt) on the Dashboard
- `web/src/Gantt.tsx` + `web/src/gantt.css`, placed under the KPI tiles; data
  from `GET /api/gantt?from=YYYY-MM-DD&to=YYYY-MM-DD` (work orders whose
  `[starts_at, ends_at]` overlaps the window, visibility applied, max 5 000,
  window capped at ~400 days; returns exact `startAt`/`endAt` instants, `today`, `now`).
- Views Week / Month / Quarter / Year (own scale, independent of the dashboard
  "Viewing" scope), Previous / Today / Next, two-tier header, weekend shading,
  today line.
- Bars split into Setup → Show → De-rig from `show_starts_at` /
  `takedown_starts_at` (now part of `OPP_COLS`); single "dates only" bar otherwise.
- Virtualised rows (40 px, only visible rows rendered), search, group by
  Country / Owner (collapsible), tooltip, click → `OpportunityDrawer`.
  View and grouping persist per browser.
- Animations: bars grow in (staggered); bars and columns transition when the
  view/period changes (stable keys); respects `prefers-reduced-motion`.
- When the period contains today it opens scrolled to jobs starting from the
  last 24 h.

### 4.9 Sales module (2026-12-04)
- **Access:** `canSeeSales(user)` = super admin, or a role with both
  `salesAccess` and `valueVisibility` (sales without values is meaningless).
  Enforced server-side by `requireSales` (`auth/index.ts`); the web uses
  `canSeeSales` from `web/src/api.ts` to show the nav item and dashboard
  snapshot. The Admin role form has a "Sales module" checkbox, disabled unless
  values are allowed, and a Sales chip on the role row.
- **API:** `server/src/api/sales.ts` → `GET /api/sales/summary`. Params:
  `scope` (this_year, last_year, last_12_months, this_quarter, this_month,
  last_month, all, custom + `from`/`to`), `basis` (`start` = job start date,
  `created` = Current RMS created date), `currency` (default: the currency with
  the largest total; currencies are never summed together), `stage`, `owner`,
  `country`. Returns `kpis`, `byMonth` (gaps filled), `byOwner`,
  `byCustomer` (top 25), `byCountry`, `byGroup` (from the cached
  `groupValues()`, line-item based, so partial while item coverage < 100%),
  `orderBands`, `itemsCoverage`. Visibility (`visibilityFor`) applies.
- `/api/opportunities` gained `currency` and `dateField`
  (`crm_created_at` | `starts_at`) so the Sales jobs table matches the summary.
- **Web:** `web/src/SalesPage.tsx` + `sales.css` — filters, six KPI tiles,
  month chart (ComposedChart), salespeople, product groups, order-size bands,
  country donut, top customers, and a jobs table (CSV export, detail drawer).
  `SalesSnapshot` is the compact dashboard card. Both react to the
  `values:changed` event and show a "values hidden" notice instead of numbers.
- Tests: `server/src/api/sales.test.ts` (periods and access rules).

### 4.10 Look and feel (2026-12-04)
- Files under `web/src/experience/`: `Splash.tsx` + `bootSignal.ts`
  (`markAppReady` / `onAppReady`; the signal is remembered so a late listener
  still sees it; removal timers kept in refs), `Shortcuts.tsx`, toasts
  (top right), `Welcome.tsx` (first-visit card with tips), back-to-top button,
  `CountUp` for KPI numbers.
- Animated gradient background, glass panels, animated cards, page
  transitions; all respect `prefers-reduced-motion`.
- Collapsible sidebar (state persisted); when collapsed, a fixed-position
  floating tooltip (`useNavTooltip`) shows the page name and a short help line
  (`NAV_HELP` in `App.tsx`). CSS tooltips were dropped because the scrolling
  menu clipped them. The top bar is sticky.
- Keyboard shortcuts: `g` then a letter goes to a page (d Dashboard, c Sales,
  o Opportunities, w Work Orders, u Upcoming, p Products, g Product Groups,
  r Rules, n Notifications, l Logs, s Settings, a Admin); `/` search, `[`
  sidebar, `t` theme, `v` values, `?` help, Esc closes.

### 4.11 Office server deployment (2026-12-04, not yet run on the server)
- Production mode = one Node process (`node server/dist/index.js`) serving
  the API and the built web app; HTTPS on 4443, HTTP on 4000.
- `deploy/install-server.ps1` (Administrator): checks Node ≥ 22.5 and
  `.env`, `npm ci`, `npm run build`, generates a certificate for the server's
  IP and computer name (`-ExtraNames` for DNS names, `-KeepCertificate` to
  reuse), adds firewall rule "CurrentRMS Ops (web)" (TCP 4443 + 4000,
  LocalSubnet only), registers scheduled tasks "CurrentRMS Ops" (at startup,
  SYSTEM, logs to `logs/server.log`) and "CurrentRMS Ops Backup" (daily 02:00),
  then health-checks.
- `deploy/update-server.ps1`: stop → backup → `git pull --ff-only` →
  `npm ci` → build → start. `deploy/uninstall-server.ps1` removes the tasks
  and firewall rule, keeps files and data.
- `npm run backup` (`server/src/cli/backup.ts`): `VACUUM INTO` a consistent
  copy in `backups/` (`BACKUP_DIR`), keeps the `BACKUP_KEEP` (3) newest.
- `trust-cert.cmd` uses `cert.pem` beside it or `data\cert.pem`.
- The Vite dev proxy answers **503 JSON** "The app's server isn't running…"
  when the API is down (previously a bare HTTP 500 that looked like a sign-in
  fault).
- The sign-in page's secure link maps :4000 → :4443 (`secureUrl()` in `Login.tsx`).
- **Ubuntu (the actual office server, 2026-12-05):** `deploy/linux/install.sh`,
  `update.sh`, `uninstall.sh`, systemd units `currentrms-ops.service`
  (sandboxed, user `crmops`) and `currentrms-ops-backup.{service,timer}`;
  guide `docs/DEPLOY-UBUNTU.md`. `.gitattributes` forces LF for these files.
- **Hardening (2026-12-05):** security headers in `index.ts` (nosniff,
  X-Frame-Options DENY, Referrer-Policy, HSTS on HTTPS, `no-store` on /api);
  CORS off unless `CORS_ORIGINS` is set; `HTTP_HOST` (installer sets
  127.0.0.1) keeps plain HTTP local. Security model and checks: `docs/SECURITY.md`.
- Guide (Windows): `docs/DEPLOY-OFFICE-SERVER.md`. Only one copy may sync against
  Current RMS — stop the dev PC once the server is live.

## 5. API endpoint inventory (server/src/api/routes.ts, auth in authRoutes.ts)

Public/health: `GET /health`.
Auth: `GET /api/auth/providers`, `POST /api/auth/login`, `POST /api/auth/exchange`,
`POST /api/auth/logout`, `GET /api/auth/me`, admin:
`GET /api/auth/admin/users` (now includes `customRoleId`),
`POST /api/auth/admin/users` (`{ email, password, name, customRoleId? }` — always Viewer base),
`POST /api/auth/admin/users/:id/approve` (`{ customRoleId? }`),
`POST /api/auth/admin/users/:id/reject`,
`POST /api/auth/admin/users/:id/role` (`{ customRoleId: number | null }`; null = plain Viewer),
`DELETE /api/auth/admin/users/:id`,
`GET|POST /api/auth/admin/roles` (real custom roles only — the old fake
Super Admin/Admin/Viewer entries with ids 0/-1/-2 are gone),
`PUT|DELETE /api/auth/admin/roles/:id` (duplicate names → 409 with a readable
message; “Super Admin” / “Viewer” are reserved → 400),
`GET|PUT /api/auth/admin/settings`.
Data: `GET /api/meta` (+ `itemsCoverage`), `GET /api/settings`, `GET /api/filters`
(no `statuses` any more), `POST /api/sync`, `POST /api/sync/backfill`,
`GET /api/sync/status`, `GET /api/sync/runs`, `GET /api/errors`,
`GET /api/dashboard`, `GET /api/opportunities` (`sort=upcoming`, `group=<id>`,
`currency`, `dateField`), **`GET /api/sales/summary`** (`requireSales`, §4.9),
`GET /api/opportunities/:id` (explicit columns, no `raw`),
`GET /api/gantt` (work-order schedule window, §4.8),
`GET /api/work-orders`, `GET /api/upcoming` (state only, no status exclusion),
`GET /api/products`, `GET /api/products/:id/image`, `GET /api/products/:id/jobs`,
`GET /api/product-groups`, `GET /api/rules`, `POST /api/rules`,
`GET|PUT|DELETE /api/rules/:id`, `POST /api/rules/:id/evaluate`,
`POST /api/rules/evaluate-all`, `GET /api/rules/:id/matches`,
`GET /api/rules/:id/matches/detail`, `GET /api/rules/:id/preview`,
`GET /api/notifications` (each item now has `jobs[]` (≤25, scoped) and `jobCount`),
**`GET /api/notifications/unread-count`** (new; excludes “no longer matching”),
`POST /api/notifications/:id/read`, `POST /api/notifications/read-all`,
`DELETE /api/notifications/:id`.

## 6. Local DB tables (SQLite)

`users`, `sessions`, `opportunities`, `opportunity_items`, `products`,
`product_groups`, `members`, `projects`, `activities`, `monitoring_rules`,
`rule_matches`, `notifications`, `sync_runs`, `api_errors`, `app_settings`,
`product_usage`, `custom_roles`. Sync cursors live in `app_settings`
(`sync_cursor_<entity>`, `sync_full_<entity>`). Indexes added 2026-12-04:
`idx_items_type_cover`, `idx_items_product_cover`, `idx_items_rules_cover`,
`idx_items_sales_cover`. Custom-role permissions JSON gained `salesAccess`.

## 7. Testing & verification commands

- `npm run typecheck` (server + web), `npm run build`, `npm test -w server`
  (**189** unit tests green). `npm run backup` writes a DB backup.
- UI/UX, security, transport, smoke scripts live in `server/src/cli/`
  (`npm run smoke|security|uitest|verify:transport -w server`).
- Dev servers: API `http://localhost:4000` (also serves the **built** web app —
  run `npm run build -w web` after frontend edits), web dev
  `https://localhost:5173` / LAN `https://192.168.10.8:5173` (self-signed cert;
  `trust-cert.cmd` installs it). `.claude/launch.json` defines `api` and `web`
  preview configs.
- Windows notes: files mix CRLF/LF line endings — prefer exact-string edits
  over offset/regex scripting; the `python` alias opens the Microsoft Store
  and hangs, use node for scripting.

## 8. Operational state / credentials

- Super admin: email and password come from `SUPER_ADMIN_EMAIL` /
  `SUPER_ADMIN_PASSWORD` in `.env` (never write them in docs; hash synced from
  `.env`; `npm run admin:reset-password -w server`).
- Env keys: `RECENT_LOOKBACK_MONTHS`, `HISTORY_MONTHS`, `SYNC_MAX_PAGES`,
  `SYNC_INTERVAL_MINUTES`, `SYNC_ITEMS_PER_RUN`, `CURRENT_RMS_TIME_ZONE`
  (currently empty — see §4.2), `SUPER_ADMIN_EMAIL`, `SUPER_ADMIN_PASSWORD`, etc.
- Data at last check: 32 587 opportunities (20 762 quotations / 11 820 orders),
  8 728 products (6 813 active), 19 product groups, 9 rules, 48 notifications,
  line items for ≈12% of jobs.
- Users: Super Admin (owner); three Viewers on custom roles
  **Audio Incharge** (2 users) and **IT Incharge** (1 user). Both roles have
  **values OFF** (turned off at the owner's request; Audio Incharge was once
  re-saved with values on from an Admin page opened before the change, then
  turned off again — reload Admin before editing roles), quotations ON, one
  product group each.

## 9. Known issues / pending

- **Office server not live yet.** The deployment kit (§4.11) is committed but
  hasn't been run on the server. Steps: clone, copy `.env` + `data/` (stop
  the dev app first), run `deploy\install-server.ps1`.
- **LAN access to the dev PC — on hold** at the owner's request. Colleagues
  time out on `192.168.10.8`; firewall rules are correct. Prime suspect: the
  **Urban VPN** service on this PC (not stopped — needs the owner's OK). Also
  check that colleagues' IPs are in the same subnet.
- **Rule alerts outside the app (P1 #6) not built** — waiting on the owner's
  choice: email (needs SMTP settings in `.env`) or Microsoft Teams (needs an
  incoming-webhook URL).
- **Clerk token fix not verified end to end** (the agent cannot sign in with
  Clerk). Check: sign in with Clerk, wait 3–4 min, keep navigating — no sign-out.
- Line-item coverage ≈12%; product figures and department views are partial
  until the item sync catches up.
- Monitoring rules: some overlap/noise (“Work Orders” any-time rule matches
  ~11k jobs; “Jobs with IT products” vs “IT gear this week”, “Jobs using
  Lighting group” vs “Jobs with Lighting products”). Owner hasn't decided which to delete.
- Fixed 2026-12-05: drawers are portalled to `document.body` (cards'
  transform/backdrop-filter clipped them); Escape closes only the top drawer.
- Fixed 2026-12-05: shareable links `#/<page>` and `#/<page>/job/<id>`
  (`web/src/route.ts`; Back/Forward work; "Copy link" in the job panel).
  The path (`/` vs `/local-login`) is untouched because main.tsx uses it to
  choose Clerk vs local sign-in.
- Fixed 2026-12-05: phone layout (≤ 820px) — slide-in menu from a ☰ button
  (`web/src/mobile.css`, loaded last).
- `SYNC_INTERVAL_MINUTES=0` turns automatic sync off (dev copy should not
  compete with the office server: same API key, ~60 req/min shared). Line
  items cost one request per job (100 items/page); there is no bulk
  `/opportunity_items` route (verified 404), so coverage can't go faster.
- `HTTP_HOST` default is now empty (= all interfaces, IPv4 + IPv6). "0.0.0.0"
  broke the Vite proxy, which resolves localhost to ::1.

## 10. Fixes applied 2026-12-01 — earlier session (assessment P0 + P1)

- **Visibility:** one helper, `server/src/auth/scope.ts` (`visibilityFor`), drives every
  opportunity endpoint. `productGroupIds: []` is normalised to `null` (= all groups).
- **Roles:** custom-role CRUD is super-admin only. `/auth/me` returns `permissions`.
- **Rules:** evaluated against the full dataset after every sync that refreshed
  opportunities or items; API results are narrowed per user. Evaluate/preview need `manageRules`.
- **Notifications:** store `opportunity_ids`; scoped per user on read; delete needs `manageRules`.
- **Sync:** single lock, background runs with 202, interrupted-run cleanup, automatic backfill
  reruns, newest-first line-item fetching with `items_synced_at` change detection.
- **Auth:** OAuth callback on `/api/auth/<provider>/callback`; one-time code exchange;
  SSO/Clerk link only to existing verified emails; login throttling with async scrypt.
- **Dashboard:** per-currency values (superseded in §11). `PUT /api/settings` removed.

## 11. Changes in the latest session (2026-12-01, evening)

Bugs fixed:
- **Settings polling loop** — ~290 req/s to `/sync/status`: the local `useLoad`
  (App.tsx) and `useLoader` (RulesPage.tsx) returned a new `reload` each render
  and Settings listed it in effect deps. Wrapped in `useCallback`.
- **Custom roles form** — layout broken (`.form-grid` overrode it; chip
  classes unstyled; stretched button). New `role-form` layout + styles.
- **Product-group checkboxes all toggling together** — Admin read
  `g.productGroupId` but `/product-groups` rows use `id`; every box was `-1`.
- **Role assignment looked broken** — `/admin/users` didn't return the custom
  role, so the dropdown snapped back to Viewer; fake built-in role entries
  (ids 0/-1/-2) errored when used; duplicate names surfaced a raw SQLite error.
- **Price leak** — `/opportunities/:id` and its items returned `raw` payloads
  (see §3.4). Now explicit columns.
- **Sudden sign-outs** — Clerk token saved once and expiring after ~60 s (§4.4).
- **Slow loading** — dashboard 7–8 s, and ~1 s per request during syncs (§4.7);
  dashboard/settings/notifications no longer flash a skeleton on refresh.
- **Values shown to users who “shouldn't” see them** — the role form defaulted
  “See monetary values” to on; both custom roles had it. Defaults now off,
  roles show permission chips, Admin switch text corrected, and both existing
  roles had values turned off in the DB.

Product changes (from a PM review of every page):
- P0: dashboard speed; status removed everywhere (§1); orders vs quotations
  value split; line-item coverage note.
- P1: Value by currency card; ranked country list; opportunity detail drawer
  with Current RMS link on every job list; upcoming-first default sort;
  product-group filter; notifications with clickable jobs, unread badge and
  hidden “no longer matching”; CSV export on Opportunities, Work Orders,
  Upcoming, Products, Product Groups and product jobs; DD/MM/YYYY ranges;
  product drawer titled with the product; “Hidden” for masked money; clearer
  sidebar role label; product page wording no longer promises stock data.
- Roles simplified to Super Admin (owner) + Viewer + custom roles (§4.4).

## 12. Changes 2026-12-02 → 2026-12-05

- **Work order schedule (Gantt)** on the Dashboard (§4.8) and fast loading for
  restricted users (§4.7) — `23d303c`.
- **Table fixes** — Rows 25/50/100/Full limiters and paging now drive the
  request URL; sort fields map to real columns; rule controls gated by
  `manageRules` — `5985bec`.
- **Incremental sync**, backfill-loop fix, rule-match wipe fix, covering
  indexes (§4.1) — `71ffdd2`.
- **Look and feel** (§4.10) — `3e2cf6e`; the splash covering sign-in on other
  devices and the wrong secure sign-in link fixed — `bfacb7c`.
- **Sales module** (§4.9) — `9f61d94`.
- **Office server deployment kit** and the proxy 503 message (§4.11) — `f791b6e`.

- **UX and performance** — `e7bacf8`: drawers portalled to `document.body`
  with a round close button; hash links (`route.ts`) and "Copy link"; phone
  layout (`mobile.css`); Gantt full screen (auto-rotate on phones); Next
  7/30/90 day presets; premium glass (`premium.css`); `SYNC_INTERVAL_MINUTES=0`;
  dual-stack `HTTP_HOST`; products cached in memory + `idx_products_display`;
  job detail sends `groups` only (no flat `items`).
- **v1.0.0** (2026-12-05):
  - Ubuntu kit serves HTTPS on **443** (unit has `AmbientCapabilities=CAP_NET_BIND_SERVICE`);
    `update.sh` migrates an existing 4443 install (.env, ufw). Windows kit and dev stay on 4443.
  - **Office CA**: `cert:generate` creates `data/office-ca.pem` + `office-ca-key.pem`
    once (10 years) and signs `cert.pem` (leaf + CA chain, 800 days). Devices install
    the CA once from `/office-ca.crt` (public route, also `/api/office-ca.crt`; link on
    the sign-in page; `trust-cert.cmd` on Windows). `update.sh` creates the CA on
    first run. Never delete the CA key — every device would need the new CA.
  - Dashboard: users who see values now get the value card **and** the
    "Opportunities by state" chart (it was hidden for them before).
  - **SR_ branding** (`brand.tsx`): `SrMark` (underscore is a bar on the baseline),
    sidebar credit → `AboutDialog`, sign-in footer, splash, console signature
    (`logSignature`), `<meta name="author">`, package `author`. Version/build date come
    from Vite `define` (`__APP_VERSION__`, `__BUILD_DATE__`).

## 13. Recommended next steps

1. Owner decision on rule-alert delivery (email vs Teams), then build the digest.
2. Verify the Clerk sign-out fix with a real Clerk account.
3. Set `CURRENT_RMS_TIME_ZONE=Asia/Dubai` in `.env`.
4. Let the line-item sync reach 100% (or raise `SYNC_ITEMS_PER_RUN`), then
   re-check product usage and department isolation.
5. Clean up duplicate/noisy monitoring rules with the owner.
6. Remaining review items: stale-quotation report, stock / shortage monitoring
   (needs stock-level sync), shareable URLs per page, phone navigation,
   calendar/timeline view of upcoming jobs.
7. Deploy to the office server (§4.11), then stop the dev PC's sync.
8. Resume LAN troubleshooting only if the owner asks (Urban VPN first).
9. Merged local branches can be deleted (dashboard-p0-p1-fixes,
   work-order-schedule, table-paging-sorting-fixes, incremental-sync,
   look-and-feel, splash-signin-fixes, sales-module, office-server-deploy).
