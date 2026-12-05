/**
 * Backend entry point for the Current RMS Monitoring & Operations Dashboard.
 *
 * Serves the REST API and (in production) the built web app. All outbound
 * communication with Current RMS goes through `CrmHttpClient`, which exposes
 * GET only — this application can never write back to Current RMS.
 */
import express from "express";
import cors from "cors";
import path from "node:path";
import fs from "node:fs";
import https from "node:https";
import type { Request, Response, NextFunction } from "express";
import { config } from "./config.js";
import { getDb } from "./db/index.js";
import { createApiRouter, warmCaches } from "./api/routes.js";
import { createAuthRouter } from "./api/authRoutes.js";
import { attachUser, requireAuth, hidePrices, bootstrapSuperAdmin, normalizeStoredRoles } from "./auth/index.js";
import { startScheduler, rebuildProductUsage, markInterruptedRuns } from "./sync/engine.js";
import { seedDefaultRules } from "./monitoring/rules.js";

// Ensure the schema exists before serving any request.
getDb();
const interrupted = markInterruptedRuns();
if (interrupted) console.log(`[sync] marked ${interrupted} unfinished run(s) from a previous process as interrupted`);
rebuildProductUsage();
bootstrapSuperAdmin();
normalizeStoredRoles();
seedDefaultRules();

const app = express();
app.disable("x-powered-by");
// Basic hardening headers (no extra dependency). No CSP: Clerk loads its own
// scripts and frames, and a wrong policy would silently break sign-in.
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (req.secure) res.setHeader("Strict-Transport-Security", "max-age=15552000");
  if (req.path.startsWith("/api/")) res.setHeader("Cache-Control", "no-store");
  next();
});
// The web app is served from the same origin (built app, or the Vite proxy in
// development), so cross-origin access is off unless explicitly allowed.
if (config.corsOrigins.length) app.use(cors({ origin: config.corsOrigins }));
app.use(express.json({ limit: "1mb" }));

app.get("/health", (_req, res) => res.json({ ok: true, service: "currentrms-ops" }));

// The office CA certificate (public, no secrets): devices install it once as a
// trusted root so the HTTPS warning goes away for good. See docs/SECURITY.md.
app.get(["/office-ca.crt", "/api/office-ca.crt"], (_req, res) => {
  const caFile = path.join(path.dirname(config.databasePath), "office-ca.pem");
  if (!fs.existsSync(caFile)) return res.status(404).type("text").send("No office CA yet: run npm run cert:generate -w server");
  res.setHeader("Content-Disposition", "attachment; filename=\"currentrms-ops-office-ca.crt\"");
  res.type("application/x-x509-ca-cert").send(fs.readFileSync(caFile));
});

app.use(attachUser);
app.use("/api/auth", createAuthRouter());
// Everything behind /api requires an approved account.
app.use("/api", requireAuth);
app.use("/api", (req, res, next) => {
  const originalJson = res.json.bind(res);
  res.json = ((body?: unknown) => originalJson(hidePrices(body, req.user))) as typeof res.json;
  next();
});
// Malformed client JSON is an expected, handled 400 — don't spam the console.
app.use((err: { type?: string; status?: number }, _req: Request, res: Response, next: NextFunction) => {
  if (err.type === "entity.parse.failed" || err.status === 400) {
    res.status(400).json({ error: "Malformed JSON body." });
    return;
  }
  next(err);
});
app.use("/api", createApiRouter());

// Serve the built web app when present (production / `npm start`).
const webDist = path.resolve(config.repoRoot, "web", "dist");
if (fs.existsSync(webDist)) {
  app.use(express.static(webDist));
  app.get(/^(?!\/api|\/health).*/, (_req, res) => {
    res.sendFile(path.join(webDist, "index.html"));
  });
}

// HTTP_HOST=127.0.0.1 keeps plain HTTP on the server itself (health checks,
// backups), so passwords only ever cross the network over HTTPS.
const onListen = () => {
  console.log(`[api] listening on http://${config.httpHost || "localhost"}:${config.port}`);
  console.log(`[api] health: http://localhost:${config.port}/health`);
  console.log(`[db]  ${config.databasePath}`);
  // After the port is open, so start-up isn't delayed.
  setTimeout(warmCaches, 500);
};
const server = config.httpHost ? app.listen(config.port, config.httpHost, onListen) : app.listen(config.port, onListen);

server.on("error", (err) => {
  console.error("[api] failed to start:", err);
  process.exitCode = 1;
});

// Periodic sync if credentials are configured (see .env).
startScheduler(config.sync.intervalMinutes);

// Optional HTTPS listener for OAuth callbacks. Microsoft/Google will not
// redirect to a plain-HTTP LAN address, so this is required for SSO.
const dataDir = path.dirname(config.databasePath);
const certPath = config.auth.tlsCertPath || path.join(dataDir, "cert.pem");
const keyPath = config.auth.tlsKeyPath || path.join(dataDir, "key.pem");
if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
  https
    .createServer({ cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) }, app)
    .listen(config.auth.httpsPort, () => {
      console.log(`[api] HTTPS listening on https://0.0.0.0:${config.auth.httpsPort} (OAuth callbacks)`);
    });
} else {
  console.warn("[api] no TLS certificate found — SSO callbacks over HTTP will be rejected by providers.");
}
