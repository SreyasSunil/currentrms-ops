/**
 * Authentication & authorisation for the local dashboard.
 *
 * There is exactly one super admin (bootstrapped from SUPER_ADMIN_EMAIL /
 * SUPER_ADMIN_PASSWORD in .env). Everyone else signs in with Microsoft or
 * Google and lands in `pending` until the super admin approves them and gives
 * them a role.
 *
 * This module only manages LOCAL users and sessions. It never sends anything
 * to Current RMS — the read-only guarantee is unaffected.
 */
import { randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { config } from "../config.js";
import { all, get, run } from "../db/index.js";
import { createClerkClient, verifyToken as verifyClerkJwt } from "@clerk/backend";

/** Clerk is optional — only initialised when a secret key is configured. */
const clerk = config.auth.clerkSecretKey
  ? createClerkClient({ secretKey: config.auth.clerkSecretKey })
  : null;

export function clerkEnabled(): boolean { return clerk !== null; }

export type Role = "super_admin" | "admin" | "viewer";
export type UserStatus = "pending" | "approved" | "rejected";

export interface User {
  id: number;
  email: string;
  name: string | null;
  avatar_url: string | null;
  provider: string;
  role: Role;
  custom_role_id: number | null;
  status: UserStatus;
  created_at: string;
  approved_at: string | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request { user?: User }
  }
}

// ---------------------------------------------------------------------------
// Passwords & sessions
// ---------------------------------------------------------------------------

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const expected = Buffer.from(hash, "hex");
  const actual = scryptSync(password, salt, expected.length);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** Non-blocking variant used by the login route so scrypt never stalls the event loop. */
export function verifyPasswordAsync(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return Promise.resolve(false);
  const expected = Buffer.from(hash, "hex");
  return new Promise((resolve) => {
    scrypt(password, salt, expected.length, (err, actual) => {
      if (err) { resolve(false); return; }
      resolve(expected.length === actual.length && timingSafeEqual(expected, actual));
    });
  });
}

export function createSession(userId: number): string {
  const token = randomBytes(32).toString("hex");
  const now = Date.now();
  run("INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)", [
    token,
    userId,
    new Date(now).toISOString(),
    new Date(now + 7 * 24 * 3600 * 1000).toISOString(),
  ]);
  return token;
}

export async function userFromToken(token: string | null | undefined): Promise<User | null> {
  if (!token) return null;
  // Clerk session tokens are JWTs (three dot-separated parts). Our own tokens
  // are opaque hex strings. Keep both paths so the two sign-in methods can
  // coexist without either one breaking.
  if (clerk && token.split(".").length === 3) return verifyClerkToken(token);
  const row = get<{ user_id: number }>(
    "SELECT user_id FROM sessions WHERE token = ? AND expires_at > ?",
    [token, new Date().toISOString()],
  );
  if (!row) return null;
  return getUser(row.user_id);
}

/**
 * Verify a Clerk session token, then map the Clerk identity onto our local
 * user record. Clerk owns authentication; the local record remains the source
 * of truth for approval status and role, so the existing Admin workflow works
 * unchanged and no public webhook is required.
 */
// Fetching the Clerk profile is a network call (~300 ms). It was made on every
// API request; the token itself is still verified every time (signature and
// expiry), but the Clerk-user → local-user mapping is remembered briefly.
// Role and status are always re-read from the local database.
const clerkIdentityCache = new Map<string, { userId: number; at: number }>();
const CLERK_IDENTITY_TTL_MS = 5 * 60_000;

async function verifyClerkToken(token: string): Promise<User | null> {
  if (!clerk) return null;
  const payload = await verifyClerkJwt(token, { secretKey: config.auth.clerkSecretKey });
  const cached = clerkIdentityCache.get(payload.sub);
  if (cached && Date.now() - cached.at < CLERK_IDENTITY_TTL_MS) {
    const user = getUser(cached.userId);
    if (user) return user;
    clerkIdentityCache.delete(payload.sub); // local account was removed
  }
  const user = await resolveClerkUser(payload.sub);
  if (user) clerkIdentityCache.set(payload.sub, { userId: user.id, at: Date.now() });
  return user;
}

async function resolveClerkUser(sub: string): Promise<User | null> {
  if (!clerk) return null;
  const clerkUser = await clerk.users.getUser(sub);
  const primary = clerkUser.emailAddresses.find((e) => e.id === clerkUser.primaryEmailAddressId)
    ?? clerkUser.emailAddresses[0];
  const email = primary?.emailAddress;
  if (!email) return null;
  // Never attach a Clerk identity to a local account through an unverified address.
  if (primary?.verification?.status !== "verified") return null;
  const existing = findByEmail(email);
  if (existing) {
    // Reflect Clerk's display details without touching our role/status.
    run("UPDATE users SET name = COALESCE(?, name), avatar_url = COALESCE(?, avatar_url) WHERE id = ?",
      [clerkUser.fullName ?? clerkUser.firstName ?? null, clerkUser.imageUrl ?? null, existing.id]);
    return getUser(existing.id);
  }
  const res = run(
    `INSERT INTO users (email, name, avatar_url, provider, provider_id, role, status, created_at)
     VALUES (?, ?, ?, 'clerk', ?, 'viewer', 'pending', ?)`,
    [email, clerkUser.fullName ?? clerkUser.firstName ?? null, clerkUser.imageUrl ?? null,
     clerkUser.id, new Date().toISOString()],
  );
  return getUser(Number(res.lastInsertRowid));
}

export function getUser(id: number): User | null {
  return get<User>(
    "SELECT id, email, name, avatar_url, provider, role, custom_role_id, status, created_at, approved_at FROM users WHERE id = ?",
    [id],
  ) ?? null;
}

export function findByEmail(email: string): User | null {
  return get<User>(
    "SELECT id, email, name, avatar_url, provider, role, custom_role_id, status, created_at, approved_at FROM users WHERE email = ? COLLATE NOCASE",
    [email],
  ) ?? null;
}

export function tokenFromRequest(req: Request): string | null {
  const header = req.header("authorization");
  if (header?.toLowerCase().startsWith("bearer ")) return header.slice(7).trim();
  // Images and other sub-resource requests cannot carry an Authorization
  // header. An httpOnly cookie keeps those authenticated without exposing the
  // token to JavaScript.
  const cookie = req.headers.cookie ?? "";
  for (const part of cookie.split(";")) {
    const [rawKey, ...rest] = part.trim().split("=");
    if (rawKey === "crm_session") return decodeURIComponent(rest.join("="));
  }
  return null;
}

export const SESSION_COOKIE = "crm_session";
export const SESSION_MAX_AGE = 7 * 24 * 3600 * 1000;

export async function attachUser(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const token = tokenFromRequest(req);
    req.user = (await userFromToken(token)) ?? undefined;
    // Sessions created before the cookie existed only have a token in browser
    // storage. Repair the httpOnly cookie on the first authenticated request so
    // sub-resources like <img> can authenticate too.
    const hasCookie = (req.headers.cookie ?? "").includes(`${SESSION_COOKIE}=`);
    if (req.user && token && !hasCookie) {
      const secure = req.protocol === "https" || req.header("x-forwarded-proto") === "https";
      res.cookie(SESSION_COOKIE, token, {
        httpOnly: true, sameSite: "lax", secure, path: "/", maxAge: SESSION_MAX_AGE,
      });
    }
    next();
  } catch (err) {
    // An invalid/expired Clerk token should behave like no token, not a 500.
    console.warn("[auth] token verification failed:", err instanceof Error ? err.message : String(err));
    req.user = undefined;
    next();
  }
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: "Sign in required." });
    return;
  }
  if (req.user.status !== "approved") {
    res.status(403).json({ error: "Your account is awaiting administrator approval.", pending: true });
    return;
  }
  next();
}

export function requireSuperAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) { res.status(401).json({ error: "Sign in required." }); return; }
  if (req.user.role !== "super_admin") {
    res.status(403).json({ error: "Super admin access required." });
    return;
  }
  next();
}

/**
 * Sales module access. Sales figures are monetary values, so the role must
 * also be allowed to see values; the super admin always has access.
 */
export function canSeeSales(user?: User | null): boolean {
  if (!user) return false;
  if (isSuperAdmin(user)) return true;
  const p = effectivePermissions(user);
  return p.salesAccess && p.valueVisibility;
}

/** Route guard for every /api/sales endpoint. */
export function requireSales(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) { res.status(401).json({ error: "Sign in required." }); return; }
  if (!canSeeSales(req.user)) { res.status(403).json({ error: "Your role does not include the Sales module." }); return; }
  next();
}

/** Managers (admin or super admin) may edit rules and approve changes. */
export function requireManager(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) { res.status(401).json({ error: "Sign in required." }); return; }
  if (!isSuperAdmin(req.user) && !effectivePermissions(req.user).manageRules) {
    res.status(403).json({ error: "Manager access required." });
    return;
  }
  next();
}

export function logout(token: string | null): void {
  if (token) run("DELETE FROM sessions WHERE token = ?", [token]);
}

// ---------------------------------------------------------------------------
// Bootstrap & OAuth users
// ---------------------------------------------------------------------------

/** Create the one super admin on first launch; never overwrite an existing one. */
export function bootstrapSuperAdmin(): void {
  const email = config.auth.superAdminEmail.trim();
  const password = config.auth.superAdminPassword;
  if (!email || !password) {
    console.warn("[auth] SUPER_ADMIN_EMAIL / SUPER_ADMIN_PASSWORD not set — no local admin can sign in.");
    return;
  }
  const existing = findByEmail(email);
  if (!existing) {
    run(
      `INSERT INTO users (email, name, password_hash, provider, role, status, created_at, approved_at)
       VALUES (?, ?, ?, 'password', 'super_admin', 'approved', ?, ?)`,
      [email, "Super Admin", hashPassword(password), new Date().toISOString(), new Date().toISOString()],
    );
    console.log(`[auth] super admin created: ${email}`);
  } else if (existing.role !== "super_admin") {
    run("UPDATE users SET role = 'super_admin', status = 'approved', approved_at = ? WHERE id = ?",
      [new Date().toISOString(), existing.id]);
  }
}

/**
 * Upsert a user coming from an OAuth provider. New users are `pending` and
 * have no access until the super admin approves them.
 */
export function upsertOAuthUser(info: {
  email: string; name?: string | null; avatarUrl?: string | null;
  provider: "microsoft" | "google"; providerId: string;
  /** True only when the provider vouches that the address belongs to this person. */
  emailVerified?: boolean;
}): { user: User; isNew: boolean } {
  const existing = findByEmail(info.email);
  if (existing) {
    // Linking an SSO identity to an existing account hands over that account's
    // role, so it is only allowed for a verified address, never onto a local
    // password account, and never onto an account already tied to another identity.
    if (existing.provider === "password") {
      throw new Error("This email belongs to a local account. Sign in with your password instead.");
    }
    const linked = get<{ provider_id: string | null }>("SELECT provider_id FROM users WHERE id = ?", [existing.id]);
    if (linked?.provider_id && linked.provider_id !== info.providerId) {
      throw new Error("This email is already linked to a different sign-in identity.");
    }
    if (!linked?.provider_id && !info.emailVerified) {
      throw new Error(`Your ${info.provider} account did not confirm this email address, so it cannot be linked.`);
    }
    // Do not downgrade a super admin or change an assigned role.
    run(
      "UPDATE users SET name = COALESCE(?, name), avatar_url = COALESCE(?, avatar_url), provider = ?, provider_id = ? WHERE id = ?",
      [info.name ?? null, info.avatarUrl ?? null, info.provider, info.providerId, existing.id],
    );
    return { user: getUser(existing.id) as User, isNew: false };
  }
  const res = run(
    `INSERT INTO users (email, name, avatar_url, provider, provider_id, role, status, created_at)
     VALUES (?, ?, ?, ?, ?, 'viewer', 'pending', ?)`,
    [info.email, info.name ?? null, info.avatarUrl ?? null, info.provider, info.providerId, new Date().toISOString()],
  );
  return { user: getUser(Number(res.lastInsertRowid)) as User, isNew: true };
}

// ---------------------------------------------------------------------------
// Permissions & data scoping
// ---------------------------------------------------------------------------

export function isSuperAdmin(user?: User | null): boolean {
  return user?.role === "super_admin";
}

/** Per-role data visibility. Custom roles replace the built-in defaults. */
export interface RolePermissions {
  valueVisibility: boolean;
  quotationVisibility: boolean;
  /** null = all product groups; otherwise the only groups this role may see. */
  productGroupIds: number[] | null;
  manageRules: boolean;
  /** Sales module (reports on order and quotation values). Needs valueVisibility too. */
  salesAccess: boolean;
}

const BUILTIN_PERMISSIONS: Record<Role, RolePermissions> = {
  super_admin: { valueVisibility: true, quotationVisibility: true, productGroupIds: null, manageRules: true, salesAccess: true },
  admin: { valueVisibility: true, quotationVisibility: true, productGroupIds: null, manageRules: true, salesAccess: true },
  viewer: { valueVisibility: false, quotationVisibility: false, productGroupIds: null, manageRules: false, salesAccess: false },
};

/**
 * Normalise a stored product-group list. `null`, a missing value or an empty
 * list all mean "every group" — matching the Admin UI ("Empty = all groups").
 * Restricting a role to no groups at all is not a meaningful setting.
 */
export function normalizeGroupIds(raw: unknown): number[] | null {
  if (!Array.isArray(raw)) return null;
  const ids = Array.from(new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n > 0)));
  return ids.length ? ids : null;
}

/** Parse a custom role's stored permission JSON into a complete, normalised object. */
export function parsePermissions(json: string | null | undefined): RolePermissions | null {
  if (!json) return null;
  try {
    const p = JSON.parse(json) as Record<string, unknown>;
    if (!p || typeof p !== "object") return null;
    return {
      valueVisibility: Boolean(p.valueVisibility),
      quotationVisibility: Boolean(p.quotationVisibility),
      productGroupIds: normalizeGroupIds(p.productGroupIds),
      manageRules: Boolean(p.manageRules),
      salesAccess: Boolean(p.salesAccess),
    };
  } catch {
    return null;
  }
}

/** Rewrite stored custom roles into the normalised shape (e.g. `[]` → `null`). */
export function normalizeStoredRoles(): void {
  for (const r of all<{ id: number; permissions: string }>("SELECT id, permissions FROM custom_roles")) {
    const parsed = parsePermissions(r.permissions);
    if (!parsed) continue;
    const next = JSON.stringify(parsed);
    if (next !== r.permissions) run("UPDATE custom_roles SET permissions = ? WHERE id = ?", [next, r.id]);
  }
}

export function effectivePermissions(user?: User | null): RolePermissions {
  if (!user) return BUILTIN_PERMISSIONS.viewer;
  if (user.role === "super_admin") return BUILTIN_PERMISSIONS.super_admin;
  if (user.custom_role_id != null) {
    const row = get<{ permissions: string }>("SELECT permissions FROM custom_roles WHERE id = ?", [user.custom_role_id]);
    const parsed = parsePermissions(row?.permissions);
    if (parsed) return parsed;
  }
  return BUILTIN_PERMISSIONS[user.role] ?? BUILTIN_PERMISSIONS.viewer;
}

/** Departments (product groups) this user may see. null means unrestricted. */
export function allowedProductGroups(user?: User | null): number[] | null {
  if (isSuperAdmin(user)) return null;
  return effectivePermissions(user).productGroupIds;
}

export function settingBool(key: string, fallback = false): boolean {
  const row = get<{ value: string }>("SELECT value FROM app_settings WHERE key = ?", [key]);
  if (!row) return fallback;
  return row.value === "1" || row.value.toLowerCase() === "true";
}

/**
 * Which opportunity states a user may see.
 *
 * Super admins see everything. Everyone else is restricted to Work Orders
 * (state = Order / 3), unless the super admin has enabled the global
 * "include quotations as well" switch (state = Quotation / 2).
 */
export function allowedStates(user?: User | null): number[] {
  if (isSuperAdmin(user)) return [0, 1, 2, 3];
  return (settingBool("include_quotations") || effectivePermissions(user).quotationVisibility)
    ? [2, 3] : [3];
}

/** Apply the visibility scope to a set of local opportunity rows. */
export function scopeRows<T extends Record<string, unknown>>(rows: T[], user?: User | null): T[] {
  if (isSuperAdmin(user)) return rows;
  const allowed = new Set(allowedStates(user));
  return rows.filter((r) => allowed.has(Number(r.state)));
}

const PRICE_KEYS = new Set([
  "charge_total", "chargeTotal", "price", "unit_price", "unit_charge", "unit_base_charge",
  "charge_excluding_tax_total", "charge_including_tax_total", "rental_charge_total",
  "sale_charge_total", "totalActiveValue", "activeValueByCurrency", "valueByCurrency", "rate",
]);

/**
 * When the super admin turns on "hide pricing", monetary values are blanked
 * for everyone except the super admin. This is applied to API responses, not
 * to the database, so no data is lost.
 */
export function hidePrices<T>(value: T, user?: User | null): T {
  // Hidden by default for everyone except the super admin. The Admin switch
  // can turn visibility back on intentionally.
  if (isSuperAdmin(user) || effectivePermissions(user).valueVisibility) return value;
  if (!settingBool("hide_pricing", true)) return value;
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, child] of Object.entries(v as Record<string, unknown>)) {
        out[k] = PRICE_KEYS.has(k) ? null : walk(child);
      }
      return out;
    }
    return v;
  };
  return walk(value) as T;
}

// ---------------------------------------------------------------------------
// OAuth providers
// ---------------------------------------------------------------------------

const pendingStates = new Map<string, { provider: string; expires: number }>();

function stateToken(provider: string): string {
  const now = Date.now();
  for (const [key, entry] of pendingStates) if (entry.expires <= now) pendingStates.delete(key);
  const state = randomBytes(16).toString("hex");
  pendingStates.set(state, { provider, expires: Date.now() + 10 * 60 * 1000 });
  return state;
}

function consumeState(state: string, provider: string): boolean {
  const entry = pendingStates.get(state);
  pendingStates.delete(state);
  return Boolean(entry && entry.provider === provider && entry.expires > Date.now());
}

function redirectUri(provider: string): string {
  return `${config.auth.publicBaseUrl.replace(/\/$/, "")}/api/auth/${provider}/callback`;
}

export function oauthConfigured(provider: "microsoft" | "google"): boolean {
  return provider === "microsoft"
    ? Boolean(config.auth.microsoft.clientId && config.auth.microsoft.clientSecret)
    : Boolean(config.auth.google.clientId && config.auth.google.clientSecret);
}

export function oauthAuthorizeUrl(provider: "microsoft" | "google"): string {
  if (!oauthConfigured(provider)) throw new Error(`${provider} sign-in is not configured.`);
  const state = stateToken(provider);
  if (provider === "microsoft") {
    const params = new URLSearchParams({
      client_id: config.auth.microsoft.clientId,
      response_type: "code",
      redirect_uri: redirectUri("microsoft"),
      response_mode: "query",
      scope: "openid email profile User.Read",
      state,
    });
    return `https://login.microsoftonline.com/${encodeURIComponent(config.auth.microsoft.tenantId)}/oauth2/v2.0/authorize?${params}`;
  }
  const params = new URLSearchParams({
    client_id: config.auth.google.clientId,
    response_type: "code",
    redirect_uri: redirectUri("google"),
    scope: "openid email profile",
    state,
    access_type: "online",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

async function exchangeCode(
  provider: "microsoft" | "google",
  code: string,
): Promise<{ accessToken: string }> {
  const params = new URLSearchParams({
    code,
    client_id: provider === "microsoft" ? config.auth.microsoft.clientId : config.auth.google.clientId,
    client_secret: provider === "microsoft" ? config.auth.microsoft.clientSecret : config.auth.google.clientSecret,
    redirect_uri: redirectUri(provider),
    grant_type: "authorization_code",
  });
  const url = provider === "microsoft"
    ? `https://login.microsoftonline.com/${encodeURIComponent(config.auth.microsoft.tenantId)}/oauth2/v2.0/token`
    : "https://oauth2.googleapis.com/token";
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params,
  });
  const body = await res.json() as { access_token?: string; error_description?: string };
  if (!res.ok || !body.access_token) {
    throw new Error(body.error_description ?? `OAuth token exchange failed (${res.status}).`);
  }
  return { accessToken: body.access_token };
}

async function fetchProfile(
  provider: "microsoft" | "google",
  accessToken: string,
): Promise<{ email: string; name: string | null; id: string; avatarUrl: string | null; emailVerified: boolean }> {
  const url = provider === "microsoft"
    ? "https://graph.microsoft.com/oidc/userinfo"
    : "https://openidconnect.googleapis.com/v1/userinfo";
  const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) throw new Error(`Could not read ${provider} profile (${res.status}).`);
  const p = await res.json() as {
    email?: string; email_verified?: boolean | string; preferred_username?: string;
    name?: string; sub?: string; id?: string; picture?: string;
  };
  const email = p.email || p.preferred_username;
  if (!email) throw new Error(`No email address was shared by ${provider}.`);
  // Google states verification explicitly. Microsoft does not, so an address
  // only counts as verified when it is the `email` claim from a pinned tenant
  // (multi-tenant "common" lets anyone mint any address in their own tenant).
  const tenant = config.auth.microsoft.tenantId.toLowerCase();
  const pinnedTenant = !["common", "organizations", "consumers"].includes(tenant);
  const emailVerified = provider === "google"
    ? p.email_verified === true || p.email_verified === "true"
    : Boolean(p.email) && pinnedTenant;
  if (!p.sub && !p.id) throw new Error(`No account identifier was shared by ${provider}.`);
  return {
    email,
    name: p.name ?? null,
    id: (p.sub ?? p.id) as string,
    avatarUrl: p.picture ?? null,
    emailVerified,
  };
}

export async function completeOAuth(
  provider: "microsoft" | "google",
  code: string,
  state: string,
): Promise<{ user: User; isNew: boolean; token: string }> {
  if (!consumeState(state, provider)) throw new Error("Invalid or expired sign-in state. Please try again.");
  const { accessToken } = await exchangeCode(provider, code);
  const profile = await fetchProfile(provider, accessToken);
  const { user, isNew } = upsertOAuthUser({
    email: profile.email, name: profile.name, avatarUrl: profile.avatarUrl,
    provider, providerId: profile.id, emailVerified: profile.emailVerified,
  });
  if (user.status === "rejected") throw new Error("This account has been declined by the administrator.");
  return { user, isNew, token: createSession(user.id) };
}
