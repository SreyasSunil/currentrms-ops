/**
 * End-to-end smoke test against a running local server.
 * Run with: npm run smoke -w server
 *
 * Exercises auth, roles, scoping, price hiding, list filters, images,
 * dashboard scopes, rule evaluation and sync logs. No data is written to
 * Current RMS; the temporary viewer account is deleted at the end.
 */
import { DatabaseSync } from "node:sqlite";
import { config } from "../config.js";

const BASE = process.env.SMOKE_BASE_URL ?? "http://localhost:4000";
const ADMIN_EMAIL = config.auth.superAdminEmail;
const ADMIN_PASSWORD = config.auth.superAdminPassword;
if (!ADMIN_EMAIL || !ADMIN_PASSWORD) {
  console.error("Set SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD in .env before running the smoke test.");
  process.exit(1);
}
const VIEWER_EMAIL = `smoke.viewer.${Date.now()}@example.com`;
const VIEWER_PASSWORD = "SmokePass123";

let passed = 0;
let failed = 0;
function check(name: string, condition: boolean, detail = ""): void {
  if (condition) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}
async function call(path: string, options: {
  token?: string; method?: string; body?: unknown; cookie?: string;
} = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method: options.method ?? "GET",
    headers: {
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.cookie ? { Cookie: options.cookie } : {}),
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const contentType = res.headers.get("content-type") ?? "";
  const body = contentType.includes("json") ? await res.json() : await res.arrayBuffer();
  return { status: res.status, body, cookie: res.headers.get("set-cookie") };
}
const asArray = (v: unknown): unknown[] => Array.isArray(v) ? v : [];

async function main() {
  console.log(`Smoke test against ${BASE}\n`);

  // 1. Public / auth
  const health = await call("/health");
  check("health endpoint is public", health.status === 200);
  const unauth = await call("/api/opportunities");
  check("unauthenticated API call is rejected", unauth.status === 401);
  const providers = await call("/api/auth/providers");
  check("providers endpoint reports configured methods",
    providers.status === 200 && typeof (providers.body as { clerk?: boolean }).clerk === "boolean");

  // 2. Admin login
  const login = await call("/api/auth/login", {
    method: "POST", body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  const admin = login.body as { token?: string; user?: { role: string } };
  check("super admin can sign in", login.status === 200 && Boolean(admin.token));
  check("super admin role is correct", admin.user?.role === "super_admin");
  const adminToken = admin.token ?? "";
  const sessionCookie = (login.cookie ?? "").split(";")[0];

  // 3. Image sub-resource authenticates via cookie only (the original bug)
  const img = await call("/api/products/6/image", { cookie: sessionCookie });
  check("product image loads with session cookie only", img.status === 200);
  const imgNoAuth = await call("/api/products/6/image");
  check("product image requires authentication", imgNoAuth.status === 401);
  const repair = await call("/api/meta", { token: adminToken });
  check("bearer-only sessions repair the image cookie",
    Boolean(repair.cookie && repair.cookie.includes("crm_session=")));

  // 4. Meta, dashboard scopes
  const meta = await call("/api/meta", { token: adminToken });
  check("meta exposes non-secret configuration", meta.status === 200 &&
    (meta.body as { connected?: boolean }).connected === true);
  const year = await call("/api/dashboard?scope=this_year", { token: adminToken });
  const yearData = year.body as { range?: { from: string; to: string }; kpis?: { totalOpportunities: number } };
  check("dashboard defaults to this year", yearData.range?.from?.endsWith("-01-01") === true &&
    yearData.range?.to?.endsWith("-12-31") === true);
  const week = await call("/api/dashboard?scope=this_week", { token: adminToken });
  check("dashboard timeframe narrows the record count",
    ((week.body as { kpis: { totalOpportunities: number } }).kpis.totalOpportunities) <
    (yearData.kpis?.totalOpportunities ?? 0));

  // 5. Local data quality
  const db = new DatabaseSync("../data/currentrms-ops.sqlite");
  const states = db.prepare("SELECT state, COUNT(*) n FROM opportunities GROUP BY state").all() as Array<{state:number;n:number}>;
  check("no Draft/Enquiry opportunities stored", states.every((s) => s.state >= 2));
  const activeOnly = db.prepare("SELECT COUNT(*) n FROM products WHERE active = 1").get() as {n:number};
  check("active products exist", activeOnly.n > 0);

  // 6. Opportunity lists, upcoming, filters
  const opps = await call("/api/opportunities?pageSize=5", { token: adminToken });
  check("opportunities list returns rows", (opps.body as {items:unknown[]}).items.length > 0);
  const upcoming = await call("/api/upcoming?scope=next_30_days&pageSize=100", { token: adminToken });
  const upcomingRows = (upcoming.body as {items:Array<{state:number}>}).items;
  check("upcoming excludes Draft/Enquiry", upcomingRows.every((r) => r.state >= 2));
  check("upcoming defaults to Order state only", upcomingRows.every((r) => r.state === 3));
  const withQuotes = await call("/api/upcoming?includeQuotations=true&pageSize=100", { token: adminToken });
  check("upcoming can include quotations on request",
    (withQuotes.body as {items:Array<{state:number}>}).items.some((r) => r.state === 2));
  const filters = await call("/api/filters", { token: adminToken });
  const filterData = filters.body as { states: unknown[]; countries: unknown[]; owners: unknown[] };
  check("filter options contain only committed stages", filterData.states.length === 2);
  check("delivery countries are deduplicated", new Set(filterData.countries.map((c) => (c as {code:string}).code)).size === filterData.countries.length);
  const countryFiltered = await call("/api/opportunities?country=AE&pageSize=5", { token: adminToken });
  check("country filter is applied", (countryFiltered.body as {items:Array<{country_code:string}>}).items.every((r) => r.country_code === "AE"));

  // 7. Product filters
  const products = await call("/api/products?pageSize=5", { token: adminToken });
  check("products default to active only",
    (products.body as {items:Array<{active:number}>}).items.every((p) => p.active === 1));
  const grouped = await call("/api/products?group=9&pageSize=100", { token: adminToken });
  check("product group filter is applied",
    (grouped.body as {items:Array<{product_group_id:number}>}).items.every((p) => p.product_group_id === 9));
  const paged = await call("/api/products?pageSize=10", { token: adminToken });
  check("page size option is respected", (paged.body as {items:unknown[]}).items.length === 10);

  // 8. Rules
  const rules = await call("/api/rules", { token: adminToken });
  check("rules list is available", asArray(rules.body).length > 0);
  const itRule = asArray(rules.body).find((r) => (r as {name:string}).name === "IT gear this week") as {id:number} | undefined;
  check("ready-made IT rule exists", Boolean(itRule));
  if (itRule) {
    const detail = await call(`/api/rules/${itRule.id}/matches/detail?scope=this_year&pageSize=5`, { token: adminToken });
    const detailData = detail.body as {results:Array<{
      opportunity:{id:number}; groups:{byProductGroup:Array<{name:string}>}
    }>};
    check("rule results return product-group data", detailData.results.length > 0);
    if (detailData.results.length) {
      check("rule results include Text items section", detailData.results.some((r) =>
        r.groups.byProductGroup.some((g) => g.name === "Text items")));
      const opp = await call(`/api/opportunities/${detailData.results[0].opportunity.id}`, { token: adminToken });
      check("opportunity detail returns item tree", opp.status === 200);
    }
  }

  // 9. Viewer scoping + price hiding
  const create = await call("/api/auth/admin/users", {
    token: adminToken, method: "POST",
    body: { email: VIEWER_EMAIL, password: VIEWER_PASSWORD, name: "Smoke Viewer", role: "viewer" },
  });
  check("super admin can create a local user", create.status === 201);
  const viewerLogin = await call("/api/auth/login", {
    method: "POST", body: { email: VIEWER_EMAIL, password: VIEWER_PASSWORD },
  });
  const viewerToken = (viewerLogin.body as {token?:string}).token ?? "";
  check("local viewer can sign in", Boolean(viewerToken));
  const viewerOpps = await call("/api/opportunities?pageSize=10", { token: viewerToken });
  check("viewer sees Order-state opportunities only",
    (viewerOpps.body as {items:Array<{state:number}>}).items.every((r) => r.state === 3));
  const viewerUpcoming = await call("/api/upcoming?pageSize=100", { token: viewerToken });
  check("viewer upcoming list is Order-state only",
    (viewerUpcoming.body as {items:Array<{state:number}>}).items.every((r) => r.state === 3));
  check("prices are hidden from viewers by default",
    (viewerOpps.body as {items:Array<{charge_total:number|null}>}).items.some((r) => r.charge_total === null));
  const viewerRulesBlocked = await call("/api/rules", {
    token: viewerToken, method: "POST", body: { name: "x", conditions: {} },
  });
  check("viewer cannot create rules", viewerRulesBlocked.status === 403);
  const viewerAdminBlocked = await call("/api/auth/admin/users", { token: viewerToken });
  check("viewer cannot access admin endpoints", viewerAdminBlocked.status === 403);

  // 10. Sync logs
  const runs = await call("/api/sync/runs?limit=5", { token: adminToken });
  check("sync log endpoint returns runs", asArray(runs.body).length > 0);
  const errors = await call("/api/errors?limit=5", { token: adminToken });
  check("API error log endpoint is available", errors.status === 200);

  // Cleanup
  const viewerId = (create.body as {user?:{id:number}}).user?.id;
  if (viewerId) await call(`/api/auth/admin/users/${viewerId}`, { token: adminToken, method: "DELETE" });
  db.close();

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

void main();
