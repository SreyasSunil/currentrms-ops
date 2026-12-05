# Security — Current RMS Ops

What protects the Current RMS API key, the synced data and the people using
the dashboard; what is **not** protected; and how to check it yourself after
deployment. Written for the office Ubuntu server ([DEPLOY-UBUNTU.md](DEPLOY-UBUNTU.md)).

---

## 1. The picture in one diagram

```
 Current RMS cloud  ──HTTPS (GET only)──►  Office server (Ubuntu)  ──HTTPS :443──►  Office PCs (browsers)
 api.current-rms.com                       /opt/currentrms-ops                        sign-in required
                                           ├─ .env      (API key, admin pw)  600, crmops only
                                           ├─ data/     (SQLite copy)        700, crmops only
                                           └─ backups/  (nightly copies)     700, crmops only
```

Three things need protecting:

1. **The Current RMS API key** — it opens your whole Current RMS account.
2. **The synced data** — customers, venues, jobs, prices, line items.
3. **Who sees what inside the dashboard** — roles, departments, values.

## 2. The Current RMS API key

| Protection | Detail |
|---|---|
| Only on the server | Lives in `.env` (`CURRENT_RMS_API_KEY`). Never sent to browsers — the web app only talks to `/api/*` on this server, which never returns it. |
| Not in Git | `.env` is in `.gitignore`. Only `.env.example` (empty values) is committed. |
| File permissions | `.env` is `600`, owned by the `crmops` service user; other server users can't read it. |
| Read-only use | The app's HTTP client (`server/src/crm/http.ts`) can only send **GET**. There is no code path that creates, edits or deletes anything in Current RMS. `npm run verify:transport -w server` checks this. |
| Encrypted in transit | All calls go to `https://api.current-rms.com` (TLS). |

**Limit:** the key itself is not read-only *on Current RMS's side* — anyone who
steals `.env` could use it with other software to change data. So:

- Treat `.env` like a password. Don't email or chat it; delete temporary copies.
- If you suspect it leaked (lost USB stick, old PC disposed of), **regenerate
  the key** in Current RMS (System Setup → Integrations → API), put the new one
  in `.env`, and `sudo systemctl restart currentrms-ops`.
- If Current RMS lets you tie the key to a user with limited permissions,
  prefer that.
- Server admins (anyone with `sudo`) can read `.env`. Keep that list short.

## 3. The synced data (data at rest)

| Protection | Detail |
|---|---|
| Location | `data/currentrms-ops.sqlite` and `backups/*.sqlite` on the server only. |
| File permissions | `data/` and `backups/` are `700`, owned by `crmops`; the service runs with `UMask=0077`, so new files are private too. |
| Sandboxed process | systemd: no privilege escalation, read-only OS, no access to `/home`, writes only to `data/`, `logs/`, `backups/`. |
| Not exposed | The database file is never served over the network. |

**Not protected — be aware:**

- The database and backups are **not encrypted on disk**. Someone with physical
  access to the server's disk (stolen machine, disk removed) can read them.
  Fix: put the server on **full-disk encryption** (Ubuntu installer → "Encrypt
  the new installation" / LUKS), keep the server in a locked room.
- The database keeps Current RMS's **full payload** for each job (including
  prices) in `raw` columns. The API never returns those columns, but the file
  itself contains them.
- Off-site backup copies (NAS, USB) carry the same data — store them as
  carefully as the server.
- Customers' names, venues and contacts are personal data; the company's data
  protection rules apply to this copy just as to Current RMS itself.

## 4. Data in transit inside the office

| Protection | Detail |
|---|---|
| HTTPS only on the network | Port 443 (TLS; the service holds only the CAP_NET_BIND_SERVICE capability, not root). With `HTTP_HOST=127.0.0.1`, plain HTTP port 4000 answers only on the server itself, so passwords and data never cross the network unencrypted. |
| HSTS | HTTPS responses tell browsers to always use HTTPS for this address. |
| Certificate | Signed by the server's own **office CA** (`data/office-ca.pem`, created once, 10 years). It encrypts just as well as a bought one; each device installs the CA **once** (`/office-ca.crt`, `trust-cert.cmd`) and renewals stay trusted. Keep `data/office-ca-key.pem` secret (mode 600, in backups only) — anyone with it could impersonate sites to devices that trust the CA. The CA is limited to one level (no sub-CAs). |
| Firewall | `ufw` allows 443 only from the office subnet; no router port-forward. |

## 5. Who can see what (application security)

| Control | Detail |
|---|---|
| Sign-in required | Every `/api/*` call needs a valid session, except sign-in itself and `/health` (which reveals nothing). |
| Passwords | Stored as **scrypt** hashes with a random salt; compared in constant time. Never stored or logged in plain text. |
| Brute force | 5 failed sign-ins for one email, or 50 from one IP, within 15 minutes → blocked until the window passes (HTTP 429). |
| Sessions | Random 256-bit tokens, 7-day expiry, removed on sign-out. Stored in the browser and as an `httpOnly`, `SameSite=Lax` cookie (marked `Secure` over HTTPS). |
| Approval | New SSO/Clerk users are **pending** until the super admin approves them. |
| Roles | Super Admin (owner only) / Viewer / custom roles. Only the super admin manages users and roles. |
| Department isolation | Enforced **on the server**: a restricted role only receives jobs and products in its product groups — hiding in the browser is not relied on. |
| Values | Monetary fields are removed **on the server** for anyone without value permission; the Sales module returns 403 to them. |
| Quotations | Hidden from roles without quotation permission (server-side). |
| Browser hardening | `X-Frame-Options: DENY` (no click-jacking), `nosniff`, `Referrer-Policy: same-origin`, `Cache-Control: no-store` on API responses, no `X-Powered-By`. Cross-origin API access is **off** (`CORS_ORIGINS` empty). |
| Dependencies | `npm audit --omit=dev` reported **0 known vulnerabilities** on 2026-12-05. |

**Known gaps (acceptable on an office network, worth knowing):**

- No Content-Security-Policy header (Clerk's scripts make a strict one
  fragile). React escapes all text, which is the main XSS defence.
- No audit trail of who viewed which page; sign-ins appear in the service log.
- A session lasts 7 days; on a shared PC, users should **sign out**.
- Anyone who can sign in can **Export CSV** what their role can see — give
  roles only the access people need.

## 6. Remote access (outside the office)

The app is designed for the office network. **Do not** open port 443 on the
router or use dynamic DNS to put it on the internet as it is — it would then
face password-guessing and scanning from the whole internet.

If people need it from home, use a VPN into the office network instead — e.g.
**Tailscale** or **WireGuard** on the server, or the office router's VPN. The
dashboard then stays private and works exactly as in the office.

## 7. How to be sure it's secure after deployment

Do this once after installing, and again after big changes.

**On the server:**

```bash
cd /opt/currentrms-ops
# 1. Ports: 4000 only on 127.0.0.1, 443 on the network
ss -ltnp | grep -E ':(4000|443) '
# 2. Secrets and data private to crmops
sudo ls -l .env; sudo ls -ld data backups
# 3. Service sandbox (lower exposure = better)
systemd-analyze security currentrms-ops
# 4. Firewall: only SSH and 443-from-office
sudo ufw status verbose
# 5. App never writes to Current RMS (static check of the code)
sudo -u crmops npm run verify:transport -w server
# 6. Known vulnerabilities in dependencies
sudo -u crmops npm audit --omit=dev
# 7. The app's own security test suite (auth, roles, injection, price hiding).
#    Uses the super admin from .env and cleans up the test accounts it creates.
sudo -u crmops npm run security -w server
```

**From an office PC:**

| Test | Expected |
|---|---|
| `http://<server-ip>:4000/health` | does **not** load (HTTP not exposed) |
| `https://<server-ip>/api/opportunities` (not signed in) | `{"error":"Sign in required."}` |
| Sign in as a user **without values** → Dashboard, Opportunities | money shows **Hidden**; no Sales page |
| Sign in as a **department** role (e.g. Audio Incharge) | only that department's jobs and products |
| Wrong password 6 times for one test account | "Too many failed sign-in attempts" (that email is blocked for up to 15 min) |
| Sign out, press Back | back at sign-in, no data |

**From outside the office** (phone on mobile data): `https://<office-public-ip>`
must **not** connect.

**Ongoing:**

- Keep Ubuntu patched (`unattended-upgrades`) and update the app with
  `deploy/linux/update.sh`.
- Review **Admin → users** every few months; remove people who left.
- Change the super admin password from the default you started with; use a
  long, unique one.
- Rotate the Current RMS API key if `.env` may have been exposed.
- Check that backups exist (`ls backups/`) and test a restore once.
