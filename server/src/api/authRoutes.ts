/** Local authentication endpoints (password admin + Microsoft/Google OAuth). */
import { Router, type Request, type Response } from "express";
import {
  completeOAuth,
  createSession,
  findByEmail,
  getUser,
  hashPassword,
  isSuperAdmin,
  logout,
  clerkEnabled,
  oauthAuthorizeUrl,
  oauthConfigured,
  requireAuth,
  requireSuperAdmin,
  tokenFromRequest,
  verifyPassword,
  type User,
} from "../auth/index.js";
import { SESSION_COOKIE, SESSION_MAX_AGE } from "../auth/index.js";
import { all, get, run, setSetting } from "../db/index.js";
import { config } from "../config.js";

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

  api.post("/login", (req, res) => {
    const { email, password } = (req.body ?? {}) as { email?: string; password?: string };
    if (!email || !password) {
      res.status(400).json({ error: "Email and password are required." });
      return;
    }
    const user = findByEmail(email);
    if (!user || user.provider !== "password" || !verifyPassword(password, getPasswordHash(user.id))) {
      res.status(401).json({ error: "Incorrect email or password." });
      return;
    }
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

  api.get("/oauth/:provider/callback", async (req, res) => {
    const provider = req.params.provider;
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
      // Send the token back to the SPA, which stores it for the API calls.
      const payload = encodeURIComponent(JSON.stringify({
        token: result.token, user: publicUser(result.user), isNew: result.isNew,
      }));
      res.redirect(`${config.auth.frontendBaseUrl.replace(/\/$/, "")}/?auth=${payload}`);
    } catch (err) {
      const message = encodeURIComponent(err instanceof Error ? err.message : String(err));
      res.redirect(`/?authError=${message}`);
    }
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
  api.post("/admin/users", requireAuth, requireSuperAdmin, (req, res) => {
    const { email, password, name, role } = (req.body ?? {}) as {
      email?: string; password?: string; name?: string; role?: string;
    };
    const safeRole = role === "admin" ? "admin" : "viewer";
    if (!email || !email.includes("@") || !password || password.length < 8) {
      res.status(400).json({ error: "A valid email and a password of at least 8 characters are required." });
      return;
    }
    if (findByEmail(email)) {
      res.status(409).json({ error: "An account with that email already exists." });
      return;
    }
    const res2 = run(
      `INSERT INTO users (email, name, password_hash, provider, role, status, created_at, approved_at, approved_by)
       VALUES (?, ?, ?, 'password', ?, 'approved', ?, ?, ?)`,
      [email.trim(), name?.trim() || null, hashPassword(password), safeRole,
       new Date().toISOString(), new Date().toISOString(), (req.user as User).id],
    );
    const created = getUser(Number(res2.lastInsertRowid));
    res.status(201).json({ user: created ? publicUser(created) : null });
  });

  api.get("/admin/users", requireAuth, requireSuperAdmin, (_req, res) => {
    res.json(all<User>(
      "SELECT id, email, name, avatar_url, provider, role, status, created_at, approved_at, approved_by FROM users ORDER BY created_at DESC",
    ));
  });

  api.post("/admin/users/:id/approve", requireAuth, requireSuperAdmin, (req, res) => {
    const role = String((req.body as { role?: string })?.role ?? "viewer");
    if (!["admin", "viewer"].includes(role)) {
      res.status(400).json({ error: "Role must be admin or viewer." });
      return;
    }
    const id = Number(req.params.id);
    const now = new Date().toISOString();
    run(
      `UPDATE users SET status = 'approved', role = ?, approved_at = ?, approved_by = ? WHERE id = ? AND role != 'super_admin'`,
      [role, now, (req.user as User).id, id],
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
    const role = String((req.body as { role?: string })?.role ?? "viewer");
    if (!["admin", "viewer"].includes(role)) {
      res.status(400).json({ error: "Role must be admin or viewer." });
      return;
    }
    const id = Number(req.params.id);
    run("UPDATE users SET role = ? WHERE id = ? AND role != 'super_admin'", [role, id]);
    const user = getUser(id);
    if (!user) { res.status(404).json({ error: "User not found." }); return; }
    res.json({ user: publicUser(user) });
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
    provider: u.provider, role: u.role, status: u.status,
  };
}
