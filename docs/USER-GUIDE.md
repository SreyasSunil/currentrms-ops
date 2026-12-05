# User Guide — Current RMS Monitoring & Operations Dashboard

A practical guide to using the dashboard day to day.

> **What this app is:** a read-only monitoring view of your Current RMS data.
> It pulls data into a local database and never writes anything back to
> Current RMS. Changes you make here (rules, settings, users) are local only.

---

## 1. Opening the app

### On the host PC

```
https://localhost:5173
```

or the simpler built-app URL:

```
http://localhost:4000
```

### From the office server (once it is live)

```
https://<server-address>/local-login
```

Your administrator gives you the address. See `docs/DEPLOY-OFFICE-SERVER.md`.

### On another PC on the same Wi-Fi / LAN

```
https://192.168.10.8:5173/local-login
```

Use the **local-login** address — it is the sign-in page for network users.
The first time you open it your browser will show a certificate warning; click
through it (**Advanced → Proceed**, or **Accept the Risk and Continue** in
Firefox). To stop the warning for good, use **Install the office certificate** on
the sign-in page once on that device (your administrator can help).

If your IP changes, ask the administrator for the new address.

---

## 2. Signing in

### Super admin

On the main login page, click **Sign in with email and password** and use the
credentials in the workspace `.env` (`admin@currentrms.local` by default,
password `<the password set in .env>` — ask your administrator to change it).

### Other users

Your administrator creates an account for you in **Admin → Add a local
sign-in**. Open the `/local-login` address above, enter the email and password
they gave you, and click **Sign in**.

### Microsoft / Google / Clerk

On the host PC, **Continue with Clerk** opens the Clerk sign-in box. New users
are created as **pending** and must be approved by the super admin before they
can see any data.

> Clerk's development instance only works from `localhost`. Other devices use
> local accounts, as described above.

---

## 3. Screen tour

The left sidebar has up to 12 sections, each with an icon. Click **«** at the
bottom to collapse it to icons only; hovering an icon then shows its name and
what it is for. Press **?** for keyboard shortcuts.

| Section | What it's for |
|---|---|
| **Dashboard** | Overview of jobs, the work order schedule and what's coming up |
| **Sales** | Sales figures and reports — only if your role allows it |
| **Opportunities** | All jobs/quotes in your permitted scope |
| **Work Orders** | Opportunities in Order state |
| **Upcoming Jobs** | Jobs by date window |
| **Product Monitoring** | Full product catalogue with usage data |
| **Product Groups** | Department-level product groupings |
| **Monitoring Rules** | Automated checks and their results |
| **Notifications** | Alerts when rule results change |
| **Synchronization Logs** | Sync runs and API errors |
| **Settings** | Connection status, data window, manual sync |
| **Admin** | Super admin only — users, roles and global visibility switches |

---

## 4. Dashboard

- **Viewing selector** at the top controls the timeframe. It defaults to
  **This year**. Other options: All time, Today, Next 7 days, Next 30 days,
  This week, Custom range (two date boxes).
- The cards, charts and "Coming up next" list all change with the selector.
- **Value by currency** (if you may see values) splits Work orders and
  Quotations per currency; otherwise **Opportunities by state** shows there.
  **Jobs by month** and **Jobs by delivery country** show scheduling shape.
- **Work order schedule** — a timeline (Week / Month / Quarter / Year) of every
  work order from start to end, split into Setup, Show and De-rig where those
  dates exist. Search, group by country or owner, click a bar for details.
- **Sales snapshot** (if your role has the Sales module) — headline figures
  with a link to the Sales page.
- Click **All upcoming** or **View all** to jump to the detailed tables.

> Opportunity *status* (Open, Provisional, …) isn't kept up to date in Current
> RMS, so the app doesn't use it. Everything is split by **state** instead.

### Sales

Only for the super admin and roles with **Sales module** (which also need
values). Choose a period, whether to count by job **start date** or **created
date**, a currency (currencies are never added together), and optional stage,
salesperson and country filters. You get headline figures, sales by month,
by salesperson, by product group, order sizes, by country, top customers and
the matching jobs (with **Export CSV**). Product-group figures come from line
items, so they are partial until line items are fully synced.

A blue note appears if the data hasn't been synced yet — the super admin can
click **Sync now**.

---

## 5. Opportunity tables

Opportunities, Work Orders and Upcoming Jobs share the same controls:

- ** ⚑ Filters** opens criteria: **Stage** (Quotation or Order),
  **Status**, **Delivery country**, **Owner**, and **Starts from / To**. Work
  Orders is already pinned to Order state. Use **Clear all** to reset.
- **▦ Columns** opens a checklist of columns. Your choices are remembered on
  your device. Available columns include:
  - Opportunity number, Subject, Customer, Stage, **Work Order status**
  - Starts, Ends, Value
  - Optional: Delivery country, Venue details, Setup start date, Owner,
    Opportunity ID (admin only), Reference, Chargeable days, Currency
- **Sort** — click any column heading to sort ascending, then descending, then
  back to unsorted.
- **Pagination** at the bottom of the table.

Status is shown with a colour dot: green = active/completed, amber =
provisional/reserved, red = cancelled/lost/dead, grey = unknown.

Upcoming Jobs only includes **Quotations and Orders** — Drafts and Enquiries
are excluded so the schedule view stays actionable.

### What you can see

- **Viewers** see only jobs in **Order** state (Work Orders). The super admin
  can switch on *Include quotations as well* to widen this.
- **Admins** and the **super admin** see everything, including raw IDs.
- Monetary values can be hidden globally by the super admin, or hidden just on
  your screen with the **◉ Values** button in the top bar (super admin only).
  For non-admins, all value columns and value KPIs are **not rendered at all** —
  they are absent from the tables and from the Columns picker.

Currency follows the delivery address: **AED** (UAE), **SAR** (Saudi Arabia),
**BHD** (Bahrain), **QAR** (Qatar), plus OMR, KWD, JOD, EGP, INR and others.
If no country is known, AED is used as the fallback.

---

## 6. Product Monitoring

A grid of **active** products only, each with a thumbnail image. Default
columns: image, Product, Product group, Times used, Jobs in window, Last used.

**⚑ Filters** provides: Product group, Stock method (Bulk/Serialised/None),
Stock type (Rental/Sale/All), Usage (used/never used), a custom contains filter
(name/barcode/description), Rows per page and an explicit *Include inactive*
checkbox (off by default).

**Why this page exists:** it is your equipment register. It tells you what you
own, how each item is tracked, and — most importantly — **which jobs use it**.
Click any product name to open a right-hand slide-over panel listing the
opportunities that contain it, with quantities, dates, stage, status and
delivery country. That panel also has **Usage from / Usage to** date boxes so
you can see usage in a custom timeframe. Combine that with
the product-group report in Monitoring Rules to plan by department.

Use the search box to filter by product or group name. Sort any column by
clicking its heading.

### Product Groups

Shows each group with its number of products and how many line items use it —
a quick way to see which departments are represented in your jobs.

---

## 7. Monitoring Rules

This is the main planning tool: *which opportunities in a period contain my
department's products?*

### Ready-made checks

At the top are one-click templates: **Jobs with IT products**, **Jobs with
Audio products**, **Jobs with Lighting products**, **Work Orders this week**,
**Jobs starting tomorrow**. Click **Add rule** on any of them. A template that
already exists shows **Added**.

### Building your own rule

Click **Build my own rule**:

1. Give it a name, e.g. "IT gear this week".
2. Choose a **Look at jobs** window (any time, today, tomorrow, next 7/30 days,
   this/next week, or **Custom range…** with two dates).
3. Set conditions in plain language:
   - "where the job **use equipment from a product group** → *IT*"
   - "are at a particular stage → *Order / Work Order*"
   - "have a particular status → *Reserved*"
   - "start within a date range → *Next 7 days*"
   - "run longer than a number of days → more than *3* days"
4. Click **+ Add another condition** if needed, then **Create rule**.

You never have to type field names or numeric IDs.

### Running and viewing results

In **Your monitoring rules**:

- **Run** evaluates that rule and raises notifications if the result set
  changed.
- **Run all rules** evaluates every active rule.
- **Disable / Enable** and **Delete** manage the rule.
- **View results** opens the planning report.

The results open with the rule's **own window** already applied (shown as a
chip, e.g. "Rule window: This week") — no redundant period dropdown. If you
want to inspect a different period, click **Review a different period** and
use the optional selector, then **Reset to rule window** to go back.

**View results** opens a right-hand **side panel** (nothing appears at the
bottom of the page). Click any job row in that panel to switch to its detail
inside the same panel, then use **‹ Back to results** to return. The detail
shows:

- **By title group** — the opportunity's line items nested exactly as Current
  RMS shows them (e.g. Video → Fixture → product names), with quantities.
- **By product group** — the same products rolled up into IT, Audio, Lighting,
  etc., each showing the title group it came from and the quantity.
- **Text items** appears as its own section so heading/note lines are not lost.

No prices are shown in monitoring results — this page is for planning
equipment, not costing.

If a job says "Line items have not been fetched yet", run a sync; product
conditions on unsynced items are reported as *unavailable* rather than guessed.

---

## 8. Notifications

A list of alerts with type, title, the affected jobs and when it happened.
Use **Mark all read**, **Mark read** or **Delete** to manage them.

Notifications are created only when a rule's match set actually changes —
re-running a stable rule stays quiet.

---

## 9. Synchronization Logs

Two tabs:

- **Runs** — each entity sync with status, pages, records, duration, start time
  and any error. Progress updates live during a long sync.
- **API errors** — HTTP errors from Current RMS calls, with endpoint, status and
  message.

---

## 10. Settings

Shows connection status, subdomain, timezone, the data window, the last
successful sync, your role and local record counts. The super admin can run a
manual sync here.

Routine syncs run every 15 minutes and fetch only what changed since the last
run (a full sweep runs once a day). History goes back **10 years**
(`HISTORY_MONTHS`), in **Quotation or Order** state only — Enquiries and
Drafts are not committed work.

---

## 11. Admin (super admin only)

### Approving users

People who sign in with Clerk appear under **Awaiting approval**. Choose a role
and click **Approve**, or click **Decline**.

Roles:

- **Super Admin** — the owner; everything, including users and switches.
- **Viewer** — read-only default.
- **Custom roles** — you create them under **Custom roles**: see values, see
  quotations, limit to product groups (departments), manage rules, and the
  **Sales module** (needs values). Each role row shows chips for what it allows.

### Adding local accounts

Under **Add a local sign-in**, enter email, name, a password (at least 8
characters) and a role, then **Create account**. Give those credentials to the
user and point them at `/local-login`.

### Global switches

- **Include quotations as well** — when off, other users see only Order-state
  jobs; when on, they also see Quotations. You always see everything.
- **Hide pricing values from other users** — blanks monetary values in every
  response for everyone except you.

---

## 12. Common problems

| Symptom | What to do |
|---|---|
| **"The app's server isn't running (or is restarting)"** | Wait a few seconds and try again. If it persists, the administrator should check the server (scheduled task "CurrentRMS Ops", `logs\server.log`). |
| **"Failed to fetch"** | Make sure the address uses the correct host, and that both servers are running. Ask the administrator to check the backend on port 4000. |
| **"Not secure" / certificate warning** | Open the **https://** address and accept the warning once, or install the office certificate (link on the sign-in page; `trust-cert.cmd` on Windows). |
| **Clerk modal keeps reopening / stuck on "Welcome back"** | Use `https://192.168.10.8:5173/local-login?reset=1` instead. |
| **Signed in but no data** | Ask the super admin to run a sync; a first sync can take several minutes. |
| **Products show "0 times used"** | Line items are only fetched for Work Orders and upcoming jobs. This is expected for catalogue-only products. |
| **A rule result says "unavailable"** | The opportunity's dates or line items are missing locally. Run a sync; the app will not guess. |
| **Opportunity IDs missing** | Raw IDs are intentionally hidden from Viewers. Use the opportunity number (e.g. `Q060940`). |

---

## 13. Date ranges

Date-range controls use a two-month calendar picker with quick presets. Click a
start day then an end day (or choose a preset), then press **Apply** — nothing
reloads while you are picking. The calendar is drawn above the page so it is
never clipped by a panel or covered by a table header.

Dates are stored in UTC but displayed as **DD/MM/YYYY HH:MM** in the document
timezone (`CURRENT_RMS_TIME_ZONE`, falling back to the computer's timezone).
This matches Current RMS. All date filters compare **local calendar days**, so
an event at 21:00 UTC on 15 July is correctly treated as 16 July in Dubai.

## 14. Quick reference

| Task | Where |
|---|---|
| See this year's overview | Dashboard |
| Find a job by number | Opportunities → search |
| See only confirmed work | Work Orders |
| Plan next week's jobs | Upcoming Jobs → Next 7 days |
| Check department equipment | Monitoring Rules → View results → By product group |
| See missing stock notes | Monitoring Rules → results → By title group / Text items |
| Approve a colleague | Admin → Awaiting approval |
| Refresh data | Settings → Run sync |
| See sales figures | Sales (if your role allows) |
| Jump to a page | `g` then a letter, e.g. `g d` Dashboard, `g c` Sales; `?` lists all |
