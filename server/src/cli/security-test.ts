/**
 * Security verification against the running local server.
 * Run with: npm run security -w server
 *
 * READ-ONLY: every request is GET/POST/PUT/DELETE against our LOCAL API only.
 * No request is sent to Current RMS. Payloads include attack strings (SQL /
 * XSS) to verify they are safely parameterised and rendered as text.
 */
import { config } from "../config.js";

const BASE = process.env.SMOKE_BASE_URL ?? "http://localhost:4000";
const EMAIL = config.auth.superAdminEmail;
const PASSWORD = config.auth.superAdminPassword;
if (!EMAIL || !PASSWORD) {
  console.error("Set SUPER_ADMIN_EMAIL / SUPER_ADMIN_PASSWORD in .env");
  process.exit(1);
}

let pass = 0, fail = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}
async function call(path: string, opts: {
  token?: string; cookie?: string; method?: string; body?: unknown; rawBody?: string;
} = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.body || opts.rawBody) headers["Content-Type"] = "application/json";
  const res = await fetch(`${BASE}${path}`, {
    method: opts.method ?? "GET", headers,
    body: opts.rawBody ?? (opts.body ? JSON.stringify(opts.body) : undefined),
  });
  const type = res.headers.get("content-type") ?? "";
  const text = await res.text();
  let body: unknown = text;
  if (type.includes("json")) { try { body = JSON.parse(text); } catch { /* keep raw */ } }
  return { status: res.status, body, text, cookie: res.headers.get("set-cookie") };
}
const arr = (v: unknown): unknown[] => Array.isArray(v) ? v : [];

async function main() {
  console.log(`Security test against ${BASE}\n`);

  // ---------------------------------------------------------------- A. Auth
  console.log("A. Authentication & session security");
  const publicPaths = ["/health", "/api/auth/providers"];
  for (const p of publicPaths) {
    check(`${p} is public`, (await call(p)).status === 200);
  }
  const protectedPaths = [
    "/api/meta", "/api/settings", "/api/opportunities", "/api/work-orders",
    "/api/upcoming", "/api/products", "/api/product-groups", "/api/dashboard",
    "/api/rules", "/api/notifications", "/api/sync/runs", "/api/errors",
    "/api/filters", "/api/opportunities/1", "/api/products/6/image",
  ];
  for (const p of protectedPaths) {
    const r = await call(p);
    check(`${p} rejects anonymous access`, r.status === 401, `got ${r.status}`);
  }
  const badLogin = await call("/api/auth/login", {
    method: "POST", body: { email: EMAIL, password: "definitely-wrong" },
  });
  check("wrong password is rejected", badLogin.status === 401);
  const badUser = await call("/api/auth/login", {
    method: "POST", body: { email: "nobody@example.com", password: "whatever" },
  });
  check("unknown user is rejected", badUser.status === 401);
  const malformed = await call("/api/auth/login", {
    method: "POST", rawBody: "{not-json",
  });
  check("malformed JSON returns 400, not 500", malformed.status === 400);

  const login = await call("/api/auth/login", {
    method: "POST", body: { email: EMAIL, password: PASSWORD },
  });
  const token = (login.body as { token?: string }).token ?? "";
  check("admin login succeeds", login.status === 200 && Boolean(token));
  const setCookie = login.cookie ?? "";
  check("session cookie is httpOnly", /httponly/i.test(setCookie));
  check("session cookie is SameSite=Lax", /samesite=lax/i.test(setCookie));
  check("session cookie is not readable via JS (no token in body cookie field)",
    !JSON.stringify(login.body).includes("crm_session"));
  const forged = await call("/api/meta", { token: "a".repeat(64) });
  check("forged token is rejected", forged.status === 401);

  // --------------------------------------------------------- B. SQL injection
  console.log("\nB. SQL injection (read-only payloads)");
  const injections = [
    "' OR 1=1 --", "'; DROP TABLE opportunities; --", "1 UNION SELECT * FROM users",
    "admin'/**/OR/**/1=1--", "1); DELETE FROM products; --",
  ];
  for (const payload of injections) {
    const r = await call(`/api/opportunities?q=${encodeURIComponent(payload)}`, { token });
    check(`search with "${payload.slice(0, 24)}" is safe`, r.status === 200, `got ${r.status}`);
  }
  for (const field of ["country", "group", "stockMethod", "stockType", "scope"]) {
    const r = await call(`/api/products?${field}=${encodeURIComponent("1 OR 1=1")}`, { token });
    check(`${field} injection is safe`, r.status === 200, `got ${r.status}`);
  }
  const pageInjection = await call("/api/opportunities?page=1%20OR%201=1", { token });
  check("page parameter injection is safe", pageInjection.status === 200);
  const after = await call("/api/opportunities?pageSize=1", { token });
  check("data still readable after injection attempts", arr((after.body as {items:unknown[]}).items).length === 1);

  // ------------------------------------------------------------- C. XSS
  console.log("\nC. XSS / content safety");
  const xss = '<script>window.__pwned=1</script>"><img src=x onerror=alert(1)>';
  for (const path of [
    `/api/opportunities?q=${encodeURIComponent(xss)}`,
    `/api/products?q=${encodeURIComponent(xss)}`,
  ]) {
    const r = await call(path, { token });
    check("API returns data, not executable HTML", r.status === 200 && typeof r.body === "object");
  }

  // ------------------------------------------------- D. Role & data scoping
  console.log("\nD. Role separation & data scoping");
  const email = `security.viewer.${Date.now()}@example.com`;
  const created = await call("/api/auth/admin/users", {
    token, method: "POST",
    body: { email, password: "ViewerPass123", name: "Sec Viewer", role: "viewer" },
  });
  check("admin can create a viewer", created.status === 201, `got ${created.status}`);
  const viewerToken = created.status === 201
    ? (created.body as {user:unknown}).user ? ((await call("/api/auth/login", {
      method: "POST", body: { email, password: "ViewerPass123" },
    })).body as {token?:string}).token ?? "" : ""
    : "";
  check("viewer can sign in", Boolean(viewerToken));

  const adminOpp = (await call("/api/opportunities?pageSize=100", { token })).body as {
    items: Array<{state:number;charge_total:number|null}>;
  };
  check("admin sees multiple states", new Set(adminOpp.items.map((o) => o.state)).size > 1);
  check("admin can see prices", adminOpp.items.some((o) => o.charge_total != null));

  const viewerOpp = (await call("/api/opportunities?pageSize=100", { token: viewerToken })).body as {
    items: Array<{state:number;charge_total:number|null}>;
  };
  check("viewer sees only Order state", viewerOpp.items.every((o) => o.state === 3));
  check("viewer prices are hidden", viewerOpp.items.every((o) => o.charge_total === null));

  const viewerDetail = await call("/api/opportunities/1", { token: viewerToken });
  check("viewer cannot open a non-Order opportunity", viewerDetail.status === 404);
  const viewerUpcoming = (await call("/api/upcoming?pageSize=100", { token: viewerToken })).body as {
    items: Array<{state:number}>;
  };
  check("viewer upcoming is Order-only", viewerUpcoming.items.every((o) => o.state === 3));
  const viewerRules = (await call("/api/rules", { token: viewerToken })).body as Array<{id:number}>;
  if (viewerRules.length) {
    const results = await call(`/api/rules/${viewerRules[0].id}/matches/detail?pageSize=5`, { token: viewerToken });
    const resultsBody = results.body as {results:Array<{opportunity:{state:number}}>};
    check("viewer rule results are Order-only",
      resultsBody.results.every((r) => r.opportunity.state === 3));
  }

  for (const p of [
    { path: "/api/rules", method: "POST", body: { name: "x", conditions: {} } },
    { path: "/api/rules/1", method: "DELETE" },
    { path: "/api/auth/admin/users", method: "GET" },
    { path: "/api/auth/admin/settings", method: "PUT", body: { hide_pricing: false } },
    { path: "/api/sync", method: "POST" },
  ]) {
    const r = await call(p.path, { token: viewerToken, method: p.method, body: p.body });
    check(`viewer denied: ${p.method} ${p.path}`, r.status === 403, `got ${r.status}`);
  }

  // ------------------------------------------------- E. Global switches
  console.log("\nE. Super-admin global switches");
  await call("/api/auth/admin/settings", {
    token, method: "PUT", body: { include_quotations: false, hide_pricing: true },
  });
  const off = (await call("/api/opportunities?pageSize=100", { token: viewerToken })).body as {
    items: Array<{state:number;charge_total:number|null}>;
  };
  check("quotations hidden when switch off", off.items.every((o) => o.state === 3));
  check("prices hidden when switch on", off.items.every((o) => o.charge_total === null));
  await call("/api/auth/admin/settings", {
    token, method: "PUT", body: { include_quotations: true, hide_pricing: false },
  });
  const on = (await call("/api/opportunities?pageSize=100", { token: viewerToken })).body as {
    items: Array<{state:number;charge_total:number|null}>;
  };
  check("quotations visible when switch on", on.items.some((o) => o.state === 2));
  check("prices visible when switch off", on.items.some((o) => o.charge_total != null));
  // restore safe defaults
  await call("/api/auth/admin/settings", {
    token, method: "PUT", body: { include_quotations: false, hide_pricing: true },
  });

  // ------------------------------------------------- F. Logout & cleanup
  console.log("\nF. Logout & temporary-user cleanup");
  await call("/api/auth/logout", { token: viewerToken, method: "POST" });
  const afterLogout = await call("/api/meta", { token: viewerToken });
  check("logout invalidates the token", afterLogout.status === 401);
  const viewerId = (created.body as {user?:{id:number}}).user?.id;
  if (viewerId) {
    const del = await call(`/api/auth/admin/users/${viewerId}`, { token, method: "DELETE" });
    check("temporary viewer removed", del.status === 200);
  }
  const selfDelete = await call("/api/auth/admin/users/1", { token, method: "DELETE" });
  check("super admin cannot delete the super admin", selfDelete.status === 400);

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) process.exitCode = 1;
}

void main();
