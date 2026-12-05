# Testing Guide

## 1. Automated tests (already run)

```powershell
npm run test        # 189 unit tests — domain logic, conditions, HTTP transport, sync, sales
npm run smoke -w server  # 34 end-to-end checks against the running server
npm run typecheck
npm run build
```

The smoke test covers: public health endpoint, auth rejection, admin/login,
image authentication via cookie, metadata, dashboard scopes, data quality
(no Draft/Enquiry), opportunity lists, upcoming scoping, filter options,
country/product-group/page-size filters, rule results with Text items, local
user creation, Viewer role scoping, price hiding, permission denials, and sync
logs. It cleans up the temporary viewer account it creates.

Run it while both dev servers are running.

---

## 2. Manual user test plan

Use this checklist to verify the app behaves as intended. Tick each item and
note anything unexpected.

### A. Sign-in and roles

1. Open `https://localhost:5173` (host) and sign in as super admin with the
   credentials in `.env`.
2. Confirm all 11 nav items are visible, including **Admin**, and the top bar
   shows **☾ Dark** and **◉/◌ Values** toggles.
3. Sign out. As super admin, create a **Viewer** account in **Admin → Add a
   local sign-in**.
4. On another device (or a private browser window) open
   `https://192.168.10.8:5173/local-login`, sign in as the Viewer.
5. Confirm: no Admin nav item, no Values toggle, **Opportunities shows only
   Order-state jobs**, and all money values appear as `—`/masked.

### B. Data window and quality

6. Dashboard defaults to **This year**. Change to Today / Next 7 days / Next 30
   days / This week / Custom range and confirm KPIs, charts and the upcoming
   list all change together.
7. Confirm no Draft or Enquiry jobs appear anywhere (Opportunities, Upcoming,
   filters, rule results).
8. Product Monitoring shows only active products. Tick **Include inactive** in
   Filters and confirm the count increases. Click a product thumbnail to open
   the full-size image viewer; Escape/✕ closes it.
9. In **Upcoming Jobs**, the **Include quotations** checkbox is off by default
   (Order jobs only). Tick it and confirm quotations appear in the list.

### C. Tables and filters

9. In Opportunities: search by opportunity number (e.g. `Q060940`), customer
   and subject.
10. Open **⚑ Filters**. Try Stage = Quotation, Delivery country = Saudi Arabia,
    Owner = a person, a start-date range. Confirm the row count changes and
    **Clear all** restores it.
11. Click column headers to confirm ascending → descending → unsorted.
12. Open **▦ Columns**, hide and show columns, then reload the page — your
    choices should persist.
13. Set **Rows** to 10 / 50 / 100 and confirm the page size changes.

### D. Product Monitoring

14. Confirm thumbnails load; products without images show a `▧` placeholder
    and no console error.
15. Filter by Product group, Stock method (Bulk/Serialised/None), Stock type
    (Rental/Sale/All), Used/Never used, and a custom contains filter.
16. Click a product name. A right-hand panel should open with the jobs that use
    it, including quantities and delivery countries. Escape / ✕ / backdrop
    should close it.

### E. Monitoring Rules (the main planning flow)

17. Create the **IT gear this week** template if not already present. Click
    **Run**, then **View results**.
18. A right-hand panel opens showing "Rule window: This week" — no redundant
    dropdown. Click **Review a different period**, choose Next 30 days, then
    **Reset to rule window**.
19. Click a job in the panel: the same panel switches to detail with **By title
    group** and **By product group** tabs, quantities, Text items section, and
    **no price figures**.
20. **‹ Back to results** returns to the list without scrolling.
21. Build a custom rule: name it, choose "use equipment from a product group →
    IT", set a custom date range, create it, run it, and cancel a sign-in from
    a different device to confirm the pending-approval flow.

### F. Operational pages

22. Run a rule twice: the second run should not create a duplicate
    notification unless the match set changed.
23. Synchronization Logs → Runs shows progress and completed syncs; API errors
    tab opens without error.
24. Settings shows the data window, last successful sync and your role. As
    super admin, run a manual sync and watch the log update live.

### G. Appearance and sessions

25. Toggle dark/light mode and reload — the choice persists.
26. As super admin, toggle **Values** off/on and confirm figures become
    `••••` / visible immediately.
27. Open `https://192.168.10.8:5173/local-login?reset=1` on a stuck device and
    confirm it returns to a clean login screen.

Record any scenario that does not match expectations.

---

### H. Sales module

1. As super admin, open **Sales**: change period, basis (start / created),
   currency; KPIs, charts and the jobs table agree.
2. Give a custom role **Sales module** with values on: its users see Sales in
   the menu and the dashboard snapshot.
3. Turn values off for that role: Sales disappears and `/api/sales/summary`
   returns 403.
4. A role without Sales module never sees the menu item or the snapshot.

### I. Look and feel

1. The splash shows once on load and never covers the sign-in form.
2. Collapse the sidebar (`[`): hovering icons shows tooltips.
3. `?` lists shortcuts; `g d`, `g c` etc. switch pages.

## 3. Security testing (next phase)

Once the functional checklist passes, we will verify:

- **Authentication bypass** — every `/api/*` route except health/auth providers
  rejects unauthenticated requests.
- **Role escalation** — Viewer cannot create rules, manage users or change
  settings; only super admin can approve users and change global switches.
- **Data scoping** — Viewer never receives non-Order opportunities through any
  endpoint (lists, detail, rule results, product drill-down, dashboard).
- **Price confidentiality** — hidden values never leak in list, detail,
  dashboard, CSV or notification payloads.
- **Read-only guarantee** — no route sends POST/PUT/PATCH/DELETE to Current
  RMS; confirm by inspecting network requests during a full sync.
- **Injection** — filter inputs (`q`, `country`, `group`, dates) are parameterised
  and cannot alter SQL.
- **XSS** — opportunity subjects, product names and rule names containing
  HTML/script are rendered as text, not executed.
- **Session security** — httpOnly cookie, SameSite, token expiry, logout
  invalidation, no credentials in browser storage or URLs.
- **Rate limiting** — sync stays within 60 requests/minute and respects 429.
- **Error handling** — failures show honest "unavailable" states, not guessed
  data or stack traces.

No destructive security test should be run against the live Current RMS account.
