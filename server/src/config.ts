/**
 * Central runtime configuration.
 *
 * All secrets are read from the environment (via `.env`) and are NEVER sent to
 * the frontend — the web app only ever sees `/api/*` responses.
 */
import dotenv from "dotenv";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
// Resolve the workspace root so `.env` is found regardless of cwd.
const repoRoot = path.resolve(here, "..", "..");
dotenv.config({ path: path.join(repoRoot, ".env") });
dotenv.config(); // also allow a server-local .env

function str(key: string, fallback = ""): string {
  const v = process.env[key];
  return v === undefined || v === "" ? fallback : v.trim();
}

function int(key: string, fallback: number): number {
  const v = process.env[key];
  if (v === undefined || v === "") return fallback;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
}

export interface Config {
  repoRoot: string;
  port: number;
  /** Interface for the plain-HTTP listener; "" = all, 127.0.0.1 = this machine only. */
  httpHost: string;
  /** Extra origins allowed to call the API cross-origin (normally none). */
  corsOrigins: string[];
  databasePath: string;
  crm: {
    subdomain: string;
    apiKey: string;
    baseUrl: string;
    timeZone: string;
  };
  sync: {
    intervalMinutes: number;
    maxPages: number;
    perPage: number;
    /** Rolling window used by routine syncs (freshness). */
    lookbackMonths: number;
    /** Full retention window used by the one-time historical backfill. */
    historyMonths: number;
    /** Max opportunities whose line items are fetched per sync run. */
    itemsPerRun: number;
    /**
     * Routine syncs fetch only records changed since the last run; every this
     * many hours an entity gets a full sweep instead (catches deletions and
     * anything a change filter can miss).
     */
    fullSweepHours: number;
  };
  auth: {
    superAdminEmail: string;
    superAdminPassword: string;
    publicBaseUrl: string;
    frontendBaseUrl: string;
    httpsPort: number;
    tlsCertPath: string;
    tlsKeyPath: string;
    clerkSecretKey: string;
    microsoft: { clientId: string; clientSecret: string; tenantId: string };
    google: { clientId: string; clientSecret: string };
  };
}

const databasePathRaw = str("DATABASE_PATH", "./data/currentrms-ops.sqlite");
const databasePath = path.isAbsolute(databasePathRaw)
  ? databasePathRaw
  : path.resolve(repoRoot, databasePathRaw);

export const config: Config = {
  repoRoot,
  port: int("PORT", 4000),
  // Empty = every interface, IPv4 and IPv6 (Node default). "0.0.0.0" would be
  // IPv4 only and break clients that resolve localhost to ::1.
  httpHost: str("HTTP_HOST", ""),
  corsOrigins: str("CORS_ORIGINS").split(",").map((s) => s.trim()).filter(Boolean),
  databasePath,
  crm: {
    subdomain: str("CURRENT_RMS_SUBDOMAIN"),
    apiKey: str("CURRENT_RMS_API_KEY"),
    baseUrl: str("CURRENT_RMS_BASE_URL", "https://api.current-rms.com/api/v1"),
    timeZone: str("CURRENT_RMS_TIME_ZONE"),
  },
  sync: {
    intervalMinutes: int("SYNC_INTERVAL_MINUTES", 15),
    maxPages: int("SYNC_MAX_PAGES", 600),
    perPage: 100, // Current RMS maximum
    lookbackMonths: Math.max(1, int("RECENT_LOOKBACK_MONTHS", int("LOOKBACK_MONTHS", 2))),
    historyMonths: Math.max(1, int("HISTORY_MONTHS", 120)),
    itemsPerRun: Math.max(1, int("SYNC_ITEMS_PER_RUN", 1500)),
    fullSweepHours: Math.max(1, int("SYNC_FULL_SWEEP_HOURS", 24)),
  },
  auth: {
    superAdminEmail: str("SUPER_ADMIN_EMAIL"),
    superAdminPassword: str("SUPER_ADMIN_PASSWORD"),
    publicBaseUrl: str("PUBLIC_BASE_URL", `http://localhost:${int("PORT", 4000)}`),
    // Where the SPA lives, used after an OAuth callback.
    frontendBaseUrl: str("FRONTEND_BASE_URL", "http://localhost:5173"),
    httpsPort: int("HTTPS_PORT", 4443),
    tlsCertPath: str("TLS_CERT_PATH", ""),
    tlsKeyPath: str("TLS_KEY_PATH", ""),
    clerkSecretKey: str("CLERK_SECRET_KEY"),
    microsoft: {
      clientId: str("MICROSOFT_CLIENT_ID"),
      clientSecret: str("MICROSOFT_CLIENT_SECRET"),
      tenantId: str("MICROSOFT_TENANT_ID", "common"),
    },
    google: {
      clientId: str("GOOGLE_CLIENT_ID"),
      clientSecret: str("GOOGLE_CLIENT_SECRET"),
    },
  },
};

/** True when both credentials are present. */
export function hasCredentials(cfg: Config = config): boolean {
  return Boolean(cfg.crm.subdomain && cfg.crm.apiKey);
}

/** Never expose secrets — used by the /api/meta endpoint. */
export function publicConfig(cfg: Config = config) {
  return {
    connected: hasCredentials(cfg),
    subdomain: cfg.crm.subdomain || null,
    baseUrl: cfg.crm.baseUrl,
    syncIntervalMinutes: cfg.sync.intervalMinutes,
    timeZone: cfg.crm.timeZone || null,
    databasePath: path.relative(cfg.repoRoot, cfg.databasePath),
  };
}

/** Ensure the directory holding the SQLite file exists. */
export function ensureDatabaseDir(cfg: Config = config): void {
  fs.mkdirSync(path.dirname(cfg.databasePath), { recursive: true });
}
