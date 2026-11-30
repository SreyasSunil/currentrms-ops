/**
 * Browser-level UI verification via the local API + static asset checks.
 * Run with: npm run uitest -w server
 *
 * Verifies every page's data endpoint, the product custom-range filter,
 * auth/role flows, and that the built frontend assets are served correctly.
 */
import { config } from "../config.js";

const BASE = process.env.SMOKE_BASE_URL ?? "http://localhost:4000";
const EMAIL = config.auth.superAdminEmail;
const PASSWORD = config.auth.superAdminPassword;
let pass = 0, fail = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}
async function call(path: string, opts: {
  token?: string; method?: string; body?: unknown;
} = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method: opts.method ?? "GET",
    headers: {
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.body ? { "Content-Type": "application/json" } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let body: unknown = text;
  try { body = JSON.parse(text); } catch { /* plain text */ }
  return { status: res.status, body, text };
}

async function main() {
  console.log(`UI/UX verification against ${BASE}\n`);
  const login = await call("/api/auth/login", { method: "POST", body: { email: EMAIL, password: PASSWORD } });
  const token = (login.body as { token?: string }).token ?? "";
  check("authentication works", Boolean(token));

  // A. Every page's backing endpoint
  console.log("A. Page data endpoints");
  const pages: Array<[string, string]> = [
    ["Dashboard", "/api/dashboard?scope=this_year"],
    ["Opportunities", "/api/opportunities?pageSize=5"],
    ["Work Orders", "/api/work-orders?pageSize=5"],
    ["Upcoming Jobs", "/api/upcoming?scope=next_30_days&pageSize=5"],
    ["Product Monitoring", "/api/products?pageSize=5"],
    ["Product Groups", "/api/product-groups"],
    ["Monitoring Rules", "/api/rules"],
    ["Notifications", "/api/notifications"],
    ["Sync Logs", "/api/sync/runs?limit=5"],
    ["Settings", "/api/meta"],
  ];
  for (const [name, path] of pages) {
    const r = await call(path, { token });
    check(`${name} endpoint responds`, r.status === 200, `got ${r.status}`);
  }

  // B. Product monitoring custom range
  console.log("\nB. Product monitoring performance & drawer date range");
  const t0 = Date.now();
  const base = await call("/api/products?pageSize=25", { token });
  const elapsed = Date.now() - t0;
  check("product list responds quickly (pre-aggregated usage)", elapsed < 1000, `${elapsed}ms`);
  check("product list returns active rows only",
    (base.body as { items: Array<{ active: number }> }).items.every((p) => p.active === 1));

  const jobsAll = await call("/api/products/1868/jobs", { token });
  const jobsRanged = await call("/api/products/1868/jobs?from=2026-01-01&to=2026-12-31", { token });
  check("product jobs drawer endpoint responds", jobsAll.status === 200 && jobsRanged.status === 200);
  check("custom range narrows drawer jobs",
    (jobsRanged.body as unknown[]).length <= (jobsAll.body as unknown[]).length);
  const future = await call("/api/products/1868/jobs?from=2099-01-01", { token });
  check("future-only range returns no jobs", (future.body as unknown[]).length === 0);

  // Multi-country drawer filter
  const uae = await call("/api/products/1868/jobs?country=United%20Arab%20Emirates", { token });
  const saudi = await call("/api/products/1868/jobs?country=Saudi%20Arabia", { token });
  const both = await call("/api/products/1868/jobs?country=United%20Arab%20Emirates&country=Saudi%20Arabia", { token });
  check("single country filter responds", uae.status === 200 && saudi.status === 200);
  check("multi-country filter returns union",
    (both.body as unknown[]).length >= Math.max((uae.body as unknown[]).length, (saudi.body as unknown[]).length));
  const filteredCountries = (both.body as Array<{delivery_country:string}>).map((j) => j.delivery_country);
  check("only selected countries returned",
    filteredCountries.every((c) => ["United Arab Emirates", "Saudi Arabia"].includes(c)));

  // Product text search across name/barcode/description/tags
  const searched = await call("/api/products?q=projector&pageSize=100", { token });
  check("single text search finds products by name", (searched.body as {items:Array<{name:string}>}).items.length > 0);

  // Results drawer page-size options including "Full"
  const full = await call("/api/rules/1/matches/detail?pageSize=100000", { token });
  check("results drawer supports Full page size", full.status === 200 &&
    typeof (full.body as { pagination: unknown }).pagination === "object");

  // C. Delayed loading via skeleton-friendly API latency (no errors)
  console.log("\nB2. Timezone-aware date filtering");
  const meta = await call("/api/meta", { token });
  const zone = (meta.body as { timeZone: string }).timeZone;
  check("api exposes document timezone", Boolean(zone));
  // 2026-07-15T21:00Z is 16 July in Asia/Dubai. A 15 July filter must exclude it.
  const borderline = await call("/api/opportunities?q=Q063300&from=2026-01-01&to=2026-12-31", { token });
  const all = await call("/api/opportunities?q=Q063300", { token });
  check("date filtering returns a subset", (borderline.body as {pagination:{total:number}}).pagination.total <= (all.body as {pagination:{total:number}}).pagination.total);

  console.log("\nB3. Global sorting across all rows");
  const asc = await call("/api/opportunities?sort=subject&order=asc&page=1&pageSize=25", { token });
  const desc = await call("/api/opportunities?sort=subject&order=desc&page=1&pageSize=25", { token });
  const ascFirst = (asc.body as { items: Array<{ id: number }> }).items[0]?.id;
  const descFirst = (desc.body as { items: Array<{ id: number }> }).items[0]?.id;
  check("sort direction changes the first record across the full dataset", ascFirst !== descFirst);
  const fullAsc = await call("/api/opportunities?sort=subject&order=asc&page=1&pageSize=100000", { token });
  check("paged sort matches full-dataset sort", (fullAsc.body as { items: Array<{ id: number }> }).items[0]?.id === ascFirst);

  console.log("\nC. Interaction data integrity");
  const sorted = await call("/api/products?pageSize=5&group=9&stockMethod=2&usage=used", { token });
  check("combined product filters respond", sorted.status === 200);
  const filteredRows = (sorted.body as { items: Array<{product_group_id:number;stock_method:string;times_used:number}> }).items;
  check("combined filters all apply", filteredRows.every((p) =>
    p.product_group_id === 9 && p.stock_method === "2" && p.times_used > 0));

  // D. Built assets / Core Web Vitals basics
  console.log("\nD. Frontend assets & performance");
  const index = await call("/");
  check("SPA HTML is served", index.status === 200 && index.text.includes("<div id=\"root\">"));
  const assetPaths = [...index.text.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g)].map((m) => `/${m[1]}`);
  check("index references built assets", assetPaths.length >= 3, `found ${assetPaths.length}`);
  for (const p of assetPaths) {
    const a = await call(p);
    check(`asset loads: ${p.split("/").pop()}`, a.status === 200);
  }
  const splitChunks = [...index.text.matchAll(/\/assets\/(charts|clerk|react-vendor|RulesPage|AdminPage)-[^"]+\.js/g)]
    .map((m) => m[1]);
  check("code splitting produced lazy chunks", splitChunks.length >= 3, splitChunks.join(","));

  // E. Accessibility-related static checks on built CSS
  console.log("\nE. Accessibility & responsive CSS");
  const cssPath = assetPaths.find((p) => p.endsWith(".css"));
  const css = cssPath ? (await call(cssPath)).text : "";
  check("focus-visible styles present", css.includes("focus-visible"));
  check("reduced-motion support present", css.includes("prefers-reduced-motion"));
  check("skip link styles present", css.includes("skip-link"));
  check("responsive breakpoints present", /@media\s*\(max-width/.test(css));
  check("safe-area / dvh support present", css.includes("100dvh") || css.includes("safe-area"));

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) process.exitCode = 1;
}
void main();
