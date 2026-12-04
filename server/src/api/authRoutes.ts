/** Local authentication endpoints (password admin + Microsoft/Google OAuth). */
import { Router, type Request, type Response } from "express";
import {
  completeOAuth,
  createSession,
  findByEmail,
  getUser,
  hashPassword,
  isSuperAdmin,
  normalizeGroupIds,
  verifyPasswordAsync,
  logout,
  clerkEnabled,
  oauthAuthorizeUrl,
  oauthConfigured,
  requireAuth,
  requireSuperAdmin,
  effectivePermissions,
  tokenFromRequest,
  type User,
} from "../auth/index.js";
import { SESSION_COOKIE, SESSION_MAX_AGE } from "../auth/index.js";
import { all, get, run, setSetting } from "../db/index.js";
import { config } from "../config.js";
import { randomBytes } from "node:crypto";

// ---------------------------------------------------------------------------
// Login throttling (in memory; resets on restart, which is acceptable for a
// single-instance internal tool).
// ---------------------------------------------------------------------------
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILS_PER_ACCOUNT = 5;
// Generous per-IP cap: behind the Vite dev proxy every browser shares one IP.
const MAX_FAILS_PER_IP = 50;
const loginFailures = new Map<string, number[]>();

function recentFailures(key: string, now: number): number[] {
  const list = (loginFailures.get(key) ?? []).filter((t) => now - t < LOGIN_WINDOW_MS);
  if (list.length) loginFailures.set(key, list); else loginFailures.delete(key);
  return list;
}

function loginBlockedFor(ip: string, email: string, now = Date.now()): number {
  const acct = recentFailures(`acct:${email}`, now);
  const byIp = recentFailures(`ip:${ip}`, now);
  const blockedBy = acct.length >= MAX_FAILS_PER_ACCOUNT ? acct : byIp.length >= MAX_FAILS_PER_IP ? byIp : null;
  if (!blockedBy) return 0;
  return Math.max(1, Math.ceil((blockedBy[0] + LOGIN_WINDOW_MS - now) / 1000));
}

function recordLoginFailure(ip: string, email: string, now = Date.now()): void {
  for (const key of [`acct:${email}`, `ip:${ip}`]) {
    const list = recentFailures(key, now);
    list.push(now);
    loginFailures.set(key, list);
  }
}

// ---------------------------------------------------------------------------
// OAuth hand-off: the callback stores the session under a one-time code and
// the SPA swaps the code for the token, so the token never sits in a URL.
// ---------------------------------------------------------------------------
const AUTH_CODE_TTL_MS = 60 * 1000;
const authCodes = new Map<string, { token: string; user: User; isNew: boolean; expires: number }>();

function issueAuthCode(token: string, user: User, isNew: boolean): string {
  const now = Date.now();
  for (const [k, v] of authCodes) if (v.expires <= now) authCodes.delete(k);
  const code = randomBytes(24).toString("hex");
  authCodes.set(code, { token, user, isNew, expires: now + AUTH_CODE_TTL_MS });
  return code;
}

export function createAuthRouter(): Router {
  const api = Router();

  api.get("/providers", (_req, res) => {
    res.json({
      password: Boolean(process.env.SUPER_ADMIN_EMAIL && process.env.SUPER_ADMIN_PASSWORD),
      microsoft: oauthConfigured("microsoft"),
      google: oauthConfigured("google"),
      clerk: clerkEnabled(),
    });
  });

  api.post("/login", async (req, res) => {
    const { email, password } = (req.body ?? {}) as { email?: string; password?: string };
    if (!email || !password) {
      res.status(400).json({ error: "Email and password are required." });
      return;
    }
    const ip = req.ip ?? "unknown";
    const key = email.trim().toLowerCase();
    const wait = loginBlockedFor(ip, key);
    if (wait > 0) {
      res.setHeader("Retry-After", String(wait));
      res.status(429).json({ error: `Too many failed sign-in attempts. Try again in ${Math.ceil(wait / 60)} minute(s).` });
      return;
    }
    const user = findByEmail(email);
    const ok = user != null && user.provider === "password"
      && await verifyPasswordAsync(password, getPasswordHash(user.id));
    if (!user || !ok) {
      recordLoginFailure(ip, key);
      res.status(401).json({ error: "Incorrect email or password." });
      return;
    }
    loginFailures.delete(`acct:${key}`);
    if (user.status !== "approved") {
      res.status(403).json({ error: "This account is not approved." });
      return;
    }
    const token = createSession(user.id);
    setSessionCookie(req, res, token);
    res.json({ token, user: publicUser(user) });
  });

  api.get("/oauth/:provider", (req, res) => {
    const provider = req.params.provider;
    if (provider !== "microsoft" && provider !== "google") {
      res.status(400).json({ error: "Unknown provider." });
      return;
    }
    try {
      res.redirect(oauthAuthorizeUrl(provider));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // The redirect URI registered with Microsoft/Google is
  // /api/auth/<provider>/callback (see redirectUri() and .env.example); the
  // /oauth/<provider>/callback form is kept for existing registrations.
  const oauthCallback = async (req: Request, res: Response) => {
    const provider = req.params.provider;
    const frontend = config.auth.frontendBaseUrl.replace(/\/$/, "");
    if (provider !== "microsoft" && provider !== "google") {
      res.status(400).send("Unknown provider.");
      return;
    }
    const code = String(req.query.code ?? "");
    const state = String(req.query.state ?? "");
    if (!code || !state) { res.status(400).send("Missing code or state."); return; }
    try {
      const result = await completeOAuth(provider, code, state);
      setSessionCookie(req, res, result.token);
      const authCode = issueAuthCode(result.token, result.user, result.isNew);
      res.redirect(`${frontend}/?authCode=${authCode}`);
    } catch (err) {
      const message = encodeURIComponent(err instanceof Error ? err.message : String(err));
      res.redirect(`${frontend}/?authError=${message}`);
    }
  };
  api.get("/oauth/:provider/callback", oauthCallback);
  api.get("/:provider/callback", oauthCallback);

  /** Swap a one-time OAuth code for the session token (single use, 60 s). */
  api.post("/exchange", (req, res) => {
    const code = String((req.body as { code?: string } | undefined)?.code ?? "");
    const entry = authCodes.get(code);
    authCodes.delete(code);
    if (!entry || entry.expires <= Date.now()) {
      res.status(400).json({ error: "This sign-in link has expired. Please sign in again." });
      return;
    }
    res.json({ token: entry.token, user: publicUser(entry.user), isNew: entry.isNew });
  });

  api.get("/me", requireAuth, (req, res) => {
    res.json({ user: publicUser(req.user as User) });
  });

  api.post("/logout", (req, res) => {
    logout(tokenFromRequest(req));
    res.clearCookie(SESSION_COOKIE, { path: "/" });
    res.json({ ok: true });
  });

  // ---- Admin: approval queue and roles -----------------------------------
  // Assignable access is "Viewer" (built-in, read-only) or a custom role the super
  // admin created. Super Admin is the owner only and is never assignable.
  /** Resolve an optional customRoleId; `undefined` means it names no existing role. */
  function resolveCustomRole(raw: unknown): number | null | undefined {
    if (raw == null || raw === "") return null;
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0) return undefined;
    return get<{ id: number }>("SELECT id FROM custom_roles WHERE id = ?", [id]) ? id : undefined;
  }

  api.post("/admin/users", requireAuth, requireSuperAdmin, (req, res) => {
    const { email, password, name, customRoleId: rawCustom } = (req.body ?? {}) as {
      email?: string; password?: string; name?: string; customRoleId?: unknown;
    };
    const customRoleId = resolveCustomRole(rawCustom);
    if (customRoleId === undefined) { res.status(400).json({ error: "Unknown custom role." }); return; }
    if (!email || !email.includes("@") || !password || password.length < 8) {
      res.status(400).json({ error: "A valid email and a password of at least 8 characters are required." });
      return;
    }
    if (findByEmail(email)) {
      res.status(409).json({ error: "An account with that email already exists." });
      return;
    }
    const res2 = run(
      `INSERT INTO users (email, name, password_hash, provider, role, custom_role_id, status, created_at, approved_at, approved_by)
       VALUES (?, ?, ?, 'password', 'viewer', ?, 'approved', ?, ?, ?)`,
      [email.trim(), name?.trim() || null, hashPassword(password), customRoleId,
       new Date().toISOString(), new Date().toISOString(), (req.user as User).id],
    );
    const created = getUser(Number(res2.lastInsertRowid));
    res.status(201).json({ user: created ? publicUser(created) : null });
  });

  api.get("/admin/users", requireAuth, requireSuperAdmin, (_req, res) => {
    res.json(all<User>(
      `SELECT id, email, name, avatar_url, provider, role, custom_role_id AS customRoleId, status,
              created_at, approved_at, approved_by
         FROM users ORDER BY created_at DESC`,
    ));
  });

  api.post("/admin/users/:id/approve", requireAuth, requireSuperAdmin, (req, res) => {
    const customRoleId = resolveCustomRole((req.body as { customRoleId?: unknown })?.customRoleId);
    if (customRoleId === undefined) { res.status(400).json({ error: "Unknown custom role." }); return; }
    const id = Number(req.params.id);
    const now = new Date().toISOString();
    run(
      `UPDATE users SET status = 'approved', role = 'viewer', custom_role_id = ?, approved_at = ?, approved_by = ?
        WHERE id = ? AND role != 'super_admin'`,
      [customRoleId, now, (req.user as User).id, id],
    );
    const user = getUser(id);
    if (!user) { res.status(404).json({ error: "User not found." }); return; }
    res.json({ user: publicUser(user) });
  });

  api.post("/admin/users/:id/reject", requireAuth, requireSuperAdmin, (req, res) => {
    const id = Number(req.params.id);
    run("UPDATE users SET status = 'rejected' WHERE id = ? AND role != 'super_admin'", [id]);
    res.json({ ok: true });
  });

  api.post("/admin/users/:id/role", requireAuth, requireSuperAdmin, (req, res) => {
    // null / omitted = plain Viewer; otherwise one of the custom roles.
    const customRoleId = resolveCustomRole((req.body as { customRoleId?: unknown })?.customRoleId);
    if (customRoleId === undefined) { res.status(400).json({ error: "Unknown custom role." }); return; }
    const id = Number(req.params.id);
    run("UPDATE users SET role = 'viewer', custom_role_id = ? WHERE id = ? AND role != 'super_admin'", [customRoleId, id]);
    const user = getUser(id);
    if (!user) { res.status(404).json({ error: "User not found." }); return; }
    res.json({ user: { ...publicUser(user), customRoleId: user.custom_role_id } });
  });

  // ---- Custom roles --------------------------------------------------------
  // Only real, editable custom roles. Super Admin and Viewer are fixed and not listed here.
  api.get("/admin/roles", requireAuth, requireSuperAdmin, (_req, res) => {
    res.json(all<{ id: number; name: string; description: string | null; permissions: string; created_at: string }>(
      "SELECT id, name, description, permissions, created_at FROM custom_roles ORDER BY name COLLATE NOCASE",
    ).map((r) => {
      let permissions: unknown;
      try { permissions = JSON.parse(r.permissions); } catch { permissions = null; }
      return { ...r, permissions };
    }));
  });

  const RESERVED_ROLE_NAMES = ["super admin", "viewer"];
  /** A readable error for a role name, or null when it is fine to use. */
  function roleNameProblem(name: string, exceptId?: number): string | null {
    if (!name) return "Role name is required.";
    if (RESERVED_ROLE_NAMES.includes(name.toLowerCase())) return `"${name}" is a built-in role name. Pick another name.`;
    const clash = get<{ id: number }>(
      "SELECT id FROM custom_roles WHERE name = ? COLLATE NOCASE AND id != ?", [name, exceptId ?? -1]);
    return clash ? `A role called "${name}" already exists.` : null;
  }

  function validatePermissions(raw: unknown): string {
    const p = raw as Record<string, unknown>;
    if (!p || typeof p !== "object") throw new Error("Permissions are required.");
    // An empty selection means "all groups", exactly as the Admin UI says.
    const ids = normalizeGroupIds(p.productGroupIds);
    return JSON.stringify({
      valueVisibility: Boolean(p.valueVisibility),
      quotationVisibility: Boolean(p.quotationVisibility),
      productGroupIds: ids,
      manageRules: Boolean(p.manageRules),
      salesAccess: Boolean(p.salesAccess),
    });
  }

  api.post("/admin/roles", requireAuth, requireSuperAdmin, (req, res) => {
    const body = req.body as { name?: string; description?: string; permissions?: unknown };
    const name = String(body.name ?? "").trim();
    const problem = roleNameProblem(name);
    if (problem) { res.status(problem.startsWith("A role") ? 409 : 400).json({ error: problem }); return; }
    try {
      const permissions = validatePermissions(body.permissions);
      const now = new Date().toISOString();
      const r = run(
        "INSERT INTO custom_roles (name, description, permissions, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        [name, body.description?.trim() || null, permissions, now, now],
      );
      const role = get<Record<string, unknown>>("SELECT * FROM custom_roles WHERE id = ?", [Number(r.lastInsertRowid)]);
      res.status(201).json({ ...role, permissions: JSON.parse(String(role?.permissions ?? "{}")) });
    } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : String(e) }); }
  });

  api.put("/admin/roles/:id", requireAuth, requireSuperAdmin, (req, res) => {
    const id = Number(req.params.id);
    const body = req.body as { name?: string; description?: string; permissions?: unknown };
    const existing = get<{ id: number }>("SELECT id FROM custom_roles WHERE id = ?", [id]);
    if (!existing) { res.status(404).json({ error: "Role not found." }); return; }
    const name = String(body.name ?? "").trim();
    const problem = roleNameProblem(name, id);
    if (problem) { res.status(problem.startsWith("A role") ? 409 : 400).json({ error: problem }); return; }
    try {
      const permissions = validatePermissions(body.permissions);
      run(
        "UPDATE custom_roles SET name = ?, description = ?, permissions = ?, updated_at = ? WHERE id = ?",
        [name, body.description?.trim() || null, permissions, new Date().toISOString(), id],
      );
      const role = get<Record<string, unknown>>("SELECT * FROM custom_roles WHERE id = ?", [id]);
      res.json({ ...role, permissions: JSON.parse(String(role?.permissions ?? "{}")) });
    } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : String(e) }); }
  });

  api.delete("/admin/roles/:id", requireAuth, requireSuperAdmin, (req, res) => {
    const id = Number(req.params.id);
    run("UPDATE users SET custom_role_id = NULL WHERE custom_role_id = ?", [id]);
    const deleted = run("DELETE FROM custom_roles WHERE id = ?", [id]).changes > 0;
    res.json({ deleted });
  });

  api.delete("/admin/users/:id", requireAuth, requireSuperAdmin, (req, res) => {
    const id = Number(req.params.id);
    const user = getUser(id);
    if (!user || isSuperAdmin(user)) {
      res.status(400).json({ error: "The super admin cannot be removed." });
      return;
    }
    run("DELETE FROM users WHERE id = ?", [id]);
    res.json({ deleted: true });
  });

  // ---- Super-admin-only global switches ----------------------------------
  api.put("/admin/settings", requireAuth, requireSuperAdmin, (req, res) => {
    const body = req.body as Record<string, unknown>;
    for (const key of ["include_quotations", "hide_pricing"] as const) {
      if (body[key] !== undefined) setSetting(key, body[key] ? "1" : "0");
    }
    res.json({ ok: true });
  });

  return api;
}

function getPasswordHash(userId: number): string {
  return get<{ password_hash: string }>(
    "SELECT password_hash FROM users WHERE id = ?",
    [userId],
  )?.password_hash ?? "";
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const secure = req.protocol === "https" || req.header("x-forwarded-proto") === "https";
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });
}

function publicUser(u: User) {
  return {
    id: u.id, email: u.email, name: u.name, avatarUrl: u.avatar_url,
    provider: u.provider, role: u.role, customRoleId: u.custom_role_id, status: u.status,
    // Lets the UI show or hide controls; the server still enforces everything.
    permissions: effectivePermissions(u),
  };
}
