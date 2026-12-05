# Running Current RMS Ops on the office Ubuntu server

This guide moves the app from the development PC to the always-on Ubuntu
server in **production mode**:

- one Node.js process serves the website and the API;
- it runs as a **systemd service** under its own locked-down user (`crmops`),
  starts at boot and restarts itself if it stops;
- the database is backed up every night at 02:00;
- people on the office network use **HTTPS only**:
  `https://<server-address>/local-login`.

Security is covered in [SECURITY.md](SECURITY.md); read section 9 of this guide
(the checklist) after installing.

Tested target: **Ubuntu Server 22.04 / 24.04 LTS**. Commands are run on the
server in a terminal (directly or over SSH).

---

## 1. What the server needs

| | |
|---|---|
| Ubuntu | 22.04 or 24.04 LTS, kept up to date |
| Node.js | **22 LTS, 22.5 or newer** (step 2) |
| Disk | ~20 GB free: database ~3.5 GB and growing, plus 3 nightly backups |
| RAM | 2 GB minimum, 4 GB comfortable (all jobs are cached in memory) |
| Network | a **fixed IP** on the office network (DHCP reservation on the router) |
| Internet | outbound HTTPS to `api.current-rms.com` (the sync); nothing inbound from the internet |
| Time | correct clock (`timedatectl` should say `System clock synchronized: yes`) |

Find the server's IP with `hostname -I` (first address).

## 2. Install the prerequisites

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y git curl ca-certificates ufw

# Node.js 22 LTS from NodeSource (Ubuntu's own package is too old)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
node --version        # must print v22.5 or newer
```

Set the time zone (logs and the nightly backup time follow it):

```bash
sudo timedatectl set-timezone Asia/Dubai
```

## 3. Get the code

```bash
sudo git clone https://github.com/SreyasSunil/currentrms-ops.git /opt/currentrms-ops
cd /opt/currentrms-ops
```

If the repository is private, GitHub asks for a username and a **personal
access token** (read-only, `Contents: Read`) instead of a password.

## 4. Copy `.env` and the database from the current PC

Two things come from the development PC. **Stop the app there first** (close
the dev servers) so the database copy is consistent.

| What | From (Windows PC) | To (server) |
|---|---|---|
| `.env` | `C:\Users\…\CurrentRMS Ops\.env` | `/opt/currentrms-ops/.env` |
| database | `…\CurrentRMS Ops\data\currentrms-ops.sqlite` | `/opt/currentrms-ops/data/` |

The easiest way is `scp` from Windows PowerShell (OpenSSH is built into
Windows 10/11; the server needs `sudo apt install -y openssh-server`):

```powershell
scp ".env" youruser@SERVER-IP:/tmp/.env
scp "data\currentrms-ops.sqlite" youruser@SERVER-IP:/tmp/
```

Then on the server:

```bash
sudo mkdir -p /opt/currentrms-ops/data
sudo mv /tmp/.env /opt/currentrms-ops/.env
sudo mv /tmp/currentrms-ops.sqlite /opt/currentrms-ops/data/
```

Only copy the `.sqlite` file — **not** `cert.pem` / `key.pem` (the server makes
its own) and not `-wal` / `-shm` files (they don't exist once the app is
stopped). Skipping the database also works: the server then syncs from
scratch, which takes a few hours.

> `.env` holds the Current RMS API key and the super admin password. Never
> email it or put it in a chat or in Git. A USB stick or `scp` is fine; delete
> any temporary copies afterwards.

## 5. Install

```bash
cd /opt/currentrms-ops
sudo bash deploy/linux/install.sh
```

What it does:

1. Checks Node.js and `.env`.
2. Creates the system user **`crmops`** (no login shell, no password) and
   makes the folder belong to it: `.env` → `600`, `data/` and `backups/` →
   `700`. Nobody else on the server can read the API key or the data.
3. `npm ci` + `npm run build` as `crmops`.
4. Creates the **office CA** (once, 10 years) and an HTTPS certificate it
   signs for the server's IP, hostname and `hostname.local` (~2 years). The
   CA for devices is served at `https://<server-ip>/office-ca.crt`.
5. Fills in production settings in `.env` **only where they are empty**:
   `HTTP_HOST=127.0.0.1`, `HTTPS_PORT=443`, `PUBLIC_BASE_URL` and
   `FRONTEND_BASE_URL` = `https://<ip>`, `CURRENT_RMS_TIME_ZONE=Asia/Dubai`.
   If the copied `.env` already has values for these from the dev PC (e.g.
   `PUBLIC_BASE_URL=https://192.168.10.8`), **edit them to the server's
   address** — see step 6.
6. Installs the systemd units `currentrms-ops.service` (sandboxed: it can write
   only to `data/`, `logs/`, `backups/`) and `currentrms-ops-backup.timer`.
7. If `ufw` is active, allows port 443 from the local subnet only.
8. Starts the app, waits for `/health`, and prints the address to share.

Options:

```bash
# also cover a DNS name on the office network
sudo bash deploy/linux/install.sh --extra-names "ops.office.lan"
# re-run without replacing the certificate (PCs keep trusting it)
sudo bash deploy/linux/install.sh --keep-certificate
```

## 6. Check `.env` on the server

```bash
sudo -u crmops nano /opt/currentrms-ops/.env      # or: sudo nano …
```

Must be right:

```env
HTTP_HOST=127.0.0.1
HTTPS_PORT=443
PUBLIC_BASE_URL=https://<server-ip>
FRONTEND_BASE_URL=https://<server-ip>
CURRENT_RMS_TIME_ZONE=Asia/Dubai
```

`HTTP_HOST=127.0.0.1` means plain HTTP (port 4000) answers only on the server
itself; the network only ever gets HTTPS, so passwords are never sent
unencrypted. After any `.env` change: `sudo systemctl restart currentrms-ops`.

## 7. Turn on the firewall

If `ufw` wasn't active, turn it on **without locking yourself out of SSH**:

```bash
sudo ufw allow OpenSSH
sudo ufw allow from 192.168.10.0/24 to any port 443 proto tcp comment "CurrentRMS Ops"
sudo ufw enable
sudo ufw status verbose
```

Replace `192.168.10.0/24` with your office subnet (from `ip -br addr`). Do
**not** forward port 443 on the office router — the app is meant for the
office network only (see SECURITY.md §6 for remote access).

## 8. First use on each office PC

1. Open `https://<server-ip>/local-login`.
2. Install the **office CA** once on each device, so the browser trusts the
   server for good (also after certificate renewals). Download it from
   `https://<server-ip>/office-ca.crt` (also linked on the sign-in page;
   click through the warning that one time).
   - **Windows:** put `trust-cert.cmd` from the repository next to the
     download (or leave it in Downloads), right-click → **Run as
     administrator**, restart the browser. Or double-click the `.crt` →
     Install Certificate → Local Machine → *Trusted Root Certification
     Authorities*.
   - **macOS:** double-click it → Keychain *System* → open it → Trust →
     *Always Trust*.
   - **iPhone/iPad:** open the link in Safari → Settings → Profile Downloaded →
     Install; then Settings → General → About → Certificate Trust Settings →
     turn it on.
   - **Android:** Settings → Security → Encryption & credentials → Install a
     certificate → CA certificate.
   - **Ubuntu desktop:** `sudo cp office-ca.crt /usr/local/share/ca-certificates/ && sudo update-ca-certificates`
     (Firefox: Settings → Certificates → Import, trust for websites).
3. Sign in with the email and password created in **Admin**.

> **Clerk sign-in** is a development instance tied to `localhost`; it will not
> work from the server address. Use local accounts (`/local-login`). Microsoft
> / Google sign-in needs `https://<server-ip>/api/auth/<provider>/callback`
> registered with the provider.

Once the server works, **stop the app on the development PC** — two copies
syncing would double the load on the Current RMS API.

## 9. After-install checklist

Run these on the server; each should match.

| Check | Command | Expected |
|---|---|---|
| Service running | `systemctl status currentrms-ops` | `active (running)` |
| Starts at boot | `systemctl is-enabled currentrms-ops` | `enabled` |
| Backup scheduled | `systemctl list-timers currentrms-ops-backup.timer` | next run 02:00 |
| HTTP is local only | `ss -ltnp \| grep -E ':(4000\|443) '` | `127.0.0.1:4000` and `*:443` (or `0.0.0.0:443`) |
| Secrets locked | `sudo ls -l /opt/currentrms-ops/.env` | `-rw------- crmops crmops` |
| Data locked | `sudo ls -ld /opt/currentrms-ops/data` | `drwx------ crmops crmops` |
| Firewall | `sudo ufw status` | 443 allowed from your subnet only, plus SSH |
| Sandbox score | `systemd-analyze security currentrms-ops` | "OK" / low exposure |
| Health | `curl -s http://127.0.0.1:4000/health` | `{"ok":true,…}` |
| From another PC | `http://<server-ip>:4000/health` | **must fail** (HTTP not exposed) |
| From another PC | `https://<server-ip>/local-login` | sign-in page |
| Sign-in | sign in as super admin, then **Settings** | last sync shows a recent time |

## 10. Day-to-day

| Task | How |
|---|---|
| Live log | `journalctl -u currentrms-ops -f` |
| Last 200 lines | `journalctl -u currentrms-ops -n 200 --no-pager` |
| Restart / stop / start | `sudo systemctl restart \| stop \| start currentrms-ops` |
| Update to the latest version | `cd /opt/currentrms-ops && sudo bash deploy/linux/update.sh` (backs up first) |
| Manual backup | `sudo systemctl start currentrms-ops-backup` → `/opt/currentrms-ops/backups/` |
| Keep more backups | `BACKUP_KEEP=7` in `.env` |
| Restore a backup | `sudo systemctl stop currentrms-ops`, then `sudo -u crmops cp backups/<file>.sqlite data/currentrms-ops.sqlite`, `sudo rm -f data/currentrms-ops.sqlite-wal data/currentrms-ops.sqlite-shm`, `sudo systemctl start currentrms-ops` |
| Reset the super admin password | change `SUPER_ADMIN_PASSWORD` in `.env`, then `sudo systemctl restart currentrms-ops` |
| Renew the certificate (~2 years) | `sudo bash deploy/linux/install.sh` — devices that trust the office CA stay trusted |
| Remove the service | `sudo bash deploy/linux/uninstall.sh` (keeps files and data) |
| OS security updates | `sudo apt install -y unattended-upgrades && sudo dpkg-reconfigure -plow unattended-upgrades` |

**Off-site backup copy:** the nightly backups live on the same disk. Copy one
regularly to another machine or a NAS (e.g. a weekly `rsync` of `backups/`),
so a dead disk doesn't lose everything. The data can always be re-synced from
Current RMS, but users, roles, rules and notifications exist only here.

## 11. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Install says Node is too old | `node --version`; reinstall from NodeSource (step 2) |
| Service keeps restarting | `journalctl -u currentrms-ops -n 100`. Common: a typo in `.env`, or the database copied while the PC app was running (copy it again) |
| `EACCES` / `SQLITE_READONLY` in the log | Files not owned by `crmops`: `sudo chown -R crmops:crmops /opt/currentrms-ops` |
| PCs time out | Firewall (`sudo ufw status`), wrong subnet in the rule, PC on guest Wi-Fi / another VLAN, or a VPN app on the PC |
| "Connection not private" every time | Install the office CA on that device (step 8). Never delete `data/office-ca.pem` / `office-ca-key.pem` — a new CA means re-installing it everywhere |
| "The app's server isn't running" | The service is stopped or restarting: `systemctl status currentrms-ops` |
| Sync errors in **Synchronization Logs** | Outbound HTTPS blocked, wrong `CURRENT_RMS_SUBDOMAIN` / API key, or the clock is wrong |
| Signed in on the old PC address | Bookmarks still point at the dev PC; use the server address |
