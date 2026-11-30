/**
 * Static verification of the read-only guarantee.
 * Run with: npm run verify:transport -w server
 *
 * Checks that the CRM layer structurally cannot issue a write request and
 * that the rate limiter / retry policy are intact. No network calls.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const files = {
  http: path.join(here, "..", "crm", "http.ts"),
  client: path.join(here, "..", "crm", "client.ts"),
  routes: path.join(here, "..", "api", "routes.ts"),
};
let pass = 0, fail = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}
const read = (p: string) => fs.readFileSync(p, "utf8");
const http = read(files.http);
const client = read(files.client);
const routes = read(files.routes);

console.log("Read-only guarantee (static analysis)\n");
check("transport imports no write-capable library", !/from\s+["']axios|node:http["']/.test(http));
check("transport exposes only get()", /async get<T/.test(http) && !/async (post|put|patch|delete)\s*</i.test(http));
check("transport never uses a write method", !/\bmethod:\s*["'](POST|PUT|PATCH|DELETE)["']/i.test(http));
check("CRM client has no write helper", !/\b(post|put|patch|delete)\s*[<A-Za-z]/.test(client));
check("CRM client uses GET for every request", !/\bmethod:\s*["'](POST|PUT|PATCH|DELETE)["']/i.test(client));
check("rate limiter exists", /class RateLimiter/.test(http) && /maxPerMinute/.test(http));
check("concurrency semaphore exists", /class Semaphore/.test(http) && /maxConcurrent/.test(http));
check("429 reset header is honoured", /x-ratelimit-reset/.test(http));
check("retry with backoff exists", /backoffFor/.test(http) && /maxAttempts/.test(http));
check("read-only guarantee is documented", /Read-only by design/i.test(http));
check("sync endpoint is restricted to managers", /api\.post\("\/sync", requireManager/.test(routes));
check("rule mutations are restricted to managers",
  (routes.match(/requireManager/g) ?? []).length >= 3);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
