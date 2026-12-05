# Current RMS Monitoring & Operations Dashboard

*Designed and built by Sreyas — **SR_***

A **read-only** monitoring dashboard for Current RMS. It pulls opportunity,
product and scheduling data from the Current RMS REST API into a local SQLite
database, then presents dashboards, filters, monitoring rules and alerts.

> **Read-only guarantee:** the HTTP transport (`server/src/crm/http.ts`)
> exposes `GET` only. There is no POST/PUT/PATCH/DELETE helper anywhere in the
> Current RMS client, so this application cannot write back to Current RMS.

## Prerequisites

- Node.js **v22.5+** (22 LTS) (uses built-in `node:sqlite`; no native compilation)
- npm 10+
- A Current RMS API key (System Setup → Integrations → API)

## Setup

```powershell
cd "C:\Users\KSA 620P-010\Desktop\CurrentRMS Ops"
npm install
copy .env.example .env
```

Fill in `.env`:

```env
CURRENT_RMS_SUBDOMAIN=your-subdomain
CURRENT_RMS_API_KEY=your-api-key
CURRENT_RMS_TIME_ZONE=Europe/London   # optional
PORT=4000
DATABASE_PATH=./data/currentrms-ops.sqlite
LOOKBACK_MONTHS=2                     # only jobs starting in the last 2 months
SYNC_MAX_PAGES=200
```

## Run

Two terminals:

```powershell
# Terminal 1 – API server + scheduler (http://localhost:4000)
npm run dev:server

# Terminal 2 – React frontend (http://localhost:5173)
npm run dev:web
```

Or start both together:

```powershell
npm run dev
```

Open **http://localhost:5173**. The frontend proxies `/api/*` to port 4000.

## First run — get data

The dashboard starts empty. Trigger a sync from **Settings → Run sync**, or:

```powershell
# Full sync (all pages; can take many minutes on large accounts)
curl.exe -X POST http://localhost:4000/api/sync

# Quick partial pull (N pages per entity)
curl.exe -X POST "http://localhost:4000/api/sync?maxPages=5&entities=product_groups,products,opportunities"

# Line items only (needed for product / product-group conditions)
curl.exe -X POST "http://localhost:4000/api/sync?maxPages=1&entities=opportunity_items"
```

Progress is visible under **Synchronization Logs**. The scheduler also runs a
full sync every `SYNC_INTERVAL_MINUTES` (default 15).

## Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Server + web together |
| `npm run dev:server` / `npm run dev:web` | Individual processes |
| `npm run build` | Compile server + build web |
| `npm run typecheck` | TypeScript check for both workspaces |
| `npm run test` | Run the 189 backend tests |
| `npm run backup` | Consistent copy of the database into `backups/` (keeps 3) |
| `npm run smoke -w server` | 37 end-to-end checks against the running server |
| `npm run security -w server` | 60 security checks (auth, injection, roles, switches) |
| `npm run verify:transport -w server` | Static read-only guarantee verification |
| `npm run db:migrate` | Apply SQLite schema |
| `npm run sync` | One-off full sync via CLI |

## Sign-in & roles

One **super admin** is created on first launch from `.env`:
`admin@currentrms.local` / `<the password set in .env>` — **change this password**.

Everyone else gets a local account created in **Admin**, or signs in with
Clerk / Microsoft / Google (new accounts start as `pending` until approved).
Access is:

- **Super Admin** — the owner only; everything.
- **Viewer** — read-only default.
- **Custom roles** — created by the super admin: values, quotations, product
  groups (department isolation), manage rules, and the **Sales module**.

Super-admin switches on the Admin page:

- **Include quotations as well** — off: everyone else sees Work Orders
  (Order state) only; on: they also see Quotations. You always see everything.
- **Hide pricing values from other users** — blanks monetary values in every
  API response for everyone except you.

To enable SSO:

1. Generate a local certificate (once): `npm run cert:generate -w server`
   (creates `data/cert.pem` and `data/key.pem` covering `localhost`,
   `127.0.0.1` and your LAN IP).
2. Register the redirect URLs below with each provider.
3. Put the client IDs/secrets in `.env`.
4. **Restart the backend** — `tsx watch` does not watch `.env` changes.

Redirect URLs (note HTTPS — providers reject plain HTTP on a LAN IP):

```
https://192.168.10.8:4443/api/auth/microsoft/callback
https://192.168.10.8:4443/api/auth/google/callback
```

The backend runs a second HTTPS listener on `HTTPS_PORT` (default 4443) just
for these callbacks. Trust the self-signed certificate on each device (or
click through the browser warning). For a permanent setup, replace it with a
real certificate / reverse proxy. If you only use this on the host machine,
you can instead set `PUBLIC_BASE_URL=http://localhost:4000` and register
`http://localhost:4000/api/auth/.../callback` — providers allow loopback HTTP.

Clerk requires a **secure context** to store its session cookie. `localhost`
is always secure, but a LAN IP over plain HTTP (`http://192.168.10.8:5173`) is
not — sign-in will appear to succeed and then drop straight back to the login
screen. Always open the app on other devices over HTTPS:

```
https://192.168.10.8:5173
```

The Vite dev server uses `data/cert.pem` / `data/key.pem` when present, so it
serves HTTPS automatically. Each device must accept the self-signed certificate
once (Advanced → Proceed). For a permanent setup, replace it with a trusted
certificate.

Add the HTTPS address to Clerk's **allowed origins** as well:
`https://192.168.10.8:5173`.

## Running it on the office server

- **Ubuntu server:** [docs/DEPLOY-UBUNTU.md](docs/DEPLOY-UBUNTU.md) — systemd service under a
  locked-down user, nightly backup timer, HTTPS-only on 443 (no port in the address), office CA certificate.
- **Windows server:** [docs/DEPLOY-OFFICE-SERVER.md](docs/DEPLOY-OFFICE-SERVER.md).
- **Security** (API key, data, access, how to verify): [docs/SECURITY.md](docs/SECURITY.md).

## Clerk sign-in (optional)

Clerk is available as a **second, optional sign-in method**. The local super
admin keeps working with no keys at all. To activate Clerk:

1. Create an app at **clerk.com**, enable the providers you want (Google,
   Microsoft, passkeys/email), and copy its keys.
2. Put them in the workspace `.env`:
   ```env
   VITE_CLERK_PUBLISHABLE_KEY=pk_test_...
   CLERK_SECRET_KEY=sk_test_...
   ```
3. Restart **both** dev servers (Vite does not hot-reload `.env`).

The login page then shows a **Sign in with Clerk** button. Clerk verifies the
identity; our backend verifies the Clerk session token and maps the person onto
a local user record. **Approval and roles stay local** — a new Clerk user is
`pending` and appears in **Admin** for approval, exactly like other SSO users.
No Clerk webhook or public tunnel is needed for this.

Use `@clerk/react` on the frontend and `@clerk/backend` on the server.

## Important definitions

- **Work Order = an Opportunity with `state === 3` (Order)**. Current RMS has
  no separate Work Order entity. See `server/src/domain/workOrder.ts`.
- **Duration** can be measured as the opportunity's total
  `starts_at → ends_at` span, or across the nine extended-scheduler stages
  (Prep, Load, Delivery, Setup, In Use, Take Down, Pickup, Unload, De-prep)
  with `any` / `all` quantifiers.
- **Dashboard defaults to this year** — change the **Viewing** selector to
  Today / Next 7 days / Next 30 days / this week / custom range / all time.
- Dashboard and rule results both support a timeframe; in rule results it
  filters the matching jobs to the period you are planning for.
- The super admin can hide all monetary values with the **◉ Values** toggle in
  the top bar (and permanently for other users via the Admin switch). A rule cannot
  silently match an opportunity whose dates or line items are not populated.
- **Data window:** only opportunities starting within `LOOKBACK_MONTHS` (default
  **2 months**) are pulled. Older jobs are pruned locally on every sync. This
  filter is pushed into the API (`q[starts_at_gteq]`), so a large account does
  not spend thousands of requests on history nobody monitors. Line items are
  fetched incrementally — once per job, then again only when Current RMS
  reports an update.
- **Monitoring rules start with ready-made checks** (IT / Audio / Lighting
  products, Work Orders this week, jobs starting tomorrow) and a plain-English
  builder — no field names or numeric IDs required. Date scopes include a
  custom range.
- **Rule results open a drill-down** showing the job's products nested under
  their Title groups (the tree from the API `path` field) and rolled up by
  Product Group.
- **Product groups are derived** from
  `opportunity_items.product_id → products.product_group_id`; they are never
  read off the opportunity itself.
- Line items are only fetched for Work Orders and opportunities starting in
  the last 30 days (Opportunity V2.1 removed items from the list endpoint).

## Architecture

```
server/src/
  crm/         HTTP transport (GET-only), rate limiter, retries, typed client
  domain/      duration maths, timezone helpers, Work Order definition
  db/          SQLite schema, access helpers, notifications
  sync/        entity sync engine + scheduler
  monitoring/  condition tree, 3-valued evaluation, rule engine
  api/         REST routes
web/src/       React dashboard (Vite)
```

Credentials stay in the backend `.env` and are never sent to the browser.
Only local data is returned by `/api/*`.
