# Running Current RMS Ops on the office server (Windows)

> Ubuntu server? Use [DEPLOY-UBUNTU.md](DEPLOY-UBUNTU.md). Security: [SECURITY.md](SECURITY.md).

This moves the app from a developer PC to an always-on office server, in
**production mode**: one Node.js process serves the website and the API,
starts with Windows (no one needs to be logged in), restarts itself if it
stops, and backs the database up every night.

Everyone on the office network then opens:

```
https://<server-address>:4443/local-login
```

---

## 1. What the server needs

| | |
|---|---|
| Windows | 10 / 11 / Server 2019+ |
| Node.js | **22 LTS, 22.5 or newer** (https://nodejs.org) |
| Git | to fetch and update the code (https://git-scm.com) |
| Disk | about 20 GB free: the database is ~3.5 GB (and growing), plus 3 nightly backups of the same size |
| Network | a **fixed IP address** on the office network (reserve it on the router), so the address people use never changes |
| Internet | outbound HTTPS to Current RMS (for the sync) |
| Power | set to never sleep (Settings → System → Power) |

Also: **no VPN app that blocks local-network connections** (we saw Urban VPN
do exactly that on the development PC).

## 2. Copy the app to the server

On the server, in an **Administrator PowerShell**:

```powershell
cd C:\
git clone https://github.com/SreyasSunil/currentrms-ops.git CurrentRMS-Ops
cd C:\CurrentRMS-Ops
```

Then copy two things across from the current PC (USB stick or network share):

1. **`.env`** (project root): the Current RMS API key, super admin login, Clerk keys. Never put it in Git.
2. **The `data` folder** (optional but recommended): the existing database, so the server doesn't spend hours re-syncing.
   **Stop the app on the old PC first** so the copy is consistent.

Check `.env` on the server has `CURRENT_RMS_TIME_ZONE=Asia/Dubai`.

## 3. Install

```powershell
powershell -ExecutionPolicy Bypass -File deploy\install-server.ps1
```

It installs and builds the app, creates an HTTPS certificate for the server's
address and computer name, opens ports 4443 and 4000 **to the local network
only**, registers two scheduled tasks ("CurrentRMS Ops" at boot and
"CurrentRMS Ops Backup" daily at 02:00), starts the app and checks it answers.
At the end it prints the address to share.

To also cover a DNS name (e.g. `ops.mediapro.local`):

```powershell
powershell -ExecutionPolicy Bypass -File deploy\install-server.ps1 -ExtraNames ops.mediapro.local
```

## 4. First use on each PC

- Open `https://<server-address>:4443/local-login`.
- The browser warns once about the certificate (it's the office's own, not a
  public one): **Advanced → Proceed**. To remove the warning for good, copy
  `trust-cert.cmd` and the server's `data\cert.pem` into one folder on the PC
  and run `trust-cert.cmd` as administrator.
- Sign in with the email and password created for them in **Admin**.

**Clerk / Google / Microsoft sign-in:** add `https://<server-address>:4443`
to Clerk's allowed origins, and the OAuth redirect URL
`https://<server-address>:4443/api/auth/<provider>/callback` in Google /
Microsoft. Set `PUBLIC_BASE_URL` and `FRONTEND_BASE_URL` in `.env` to
`https://<server-address>:4443`. Email-and-password sign-in needs none of this.

## 5. Day-to-day

| Task | How |
|---|---|
| Update to the latest version | `powershell -ExecutionPolicy Bypass -File deploy\update-server.ps1` (backs up first, then pulls, rebuilds, restarts) |
| See what it's doing | `logs\server.log` |
| Restart | Task Scheduler → "CurrentRMS Ops" → End, then Run (or reboot) |
| Manual backup | `npm run backup` → `backups\` (keeps the newest 3; `BACKUP_KEEP` in `.env` to change) |
| Restore a backup | stop the task, copy a file from `backups\` over `data\currentrms-ops.sqlite`, start the task |
| Remove the service | `powershell -ExecutionPolicy Bypass -File deploy\uninstall-server.ps1` (keeps files and data) |

## 6. If people can't reach it

1. On the server: `http://localhost:4000/health` should show `{"ok":true}`. If not, read `logs\server.log`.
2. From another PC: `http://<server-address>:4000/health`.
   - **Times out / can't be reached** → network: the server's firewall, a VPN
     app on the server, guest Wi-Fi / client isolation, or the PC is on a
     different network (its `ipconfig` address must be in the same range).
   - Works → the app is fine; use the `https://…:4443` address for sign-in.
3. **HTTP 500 / "server isn't running"** → the app is stopped or restarting;
   check the scheduled task and `logs\server.log`.

## 7. Notes

- The app is read-only towards Current RMS; the server only needs outbound HTTPS.
- Run only **one** copy against Current RMS: once the server is live, stop the
  app on the development PC (two copies would both sync and double the API load).
- The self-signed certificate lasts about 2 years; re-run the installer
  (without `-KeepCertificate`) to renew it, then re-trust it on PCs.
