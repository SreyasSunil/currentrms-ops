# Opening the dashboard from another PC

> For the permanent office setup use the server instead:
> [docs/DEPLOY-OFFICE-SERVER.md](docs/DEPLOY-OFFICE-SERVER.md). This page is
> about reaching the development PC directly.

## Important: use local accounts on other devices

The Clerk application is a **development instance**. Clerk dev instances are
tied to `localhost` and use a third-party "dev browser" cookie, so they cannot
complete a sign-in from another device on your LAN. Development instances also
don't offer an allowed-origins setting. (A paid production instance with a real
domain would be needed for Clerk to work across devices.)

So on other PCs, sign in with a **local account** instead:

1. On this PC, open the dashboard and go to **Admin**.
2. Under **Add a local sign-in**, enter the person's email, name, a password
   (8+ characters) and role (**Viewer** or a custom role), then click **Create account**.
3. Give them this address:
   ```
   https://192.168.10.8:5173
   ```
4. Give them this **direct sign-in address** (it skips Clerk completely):
   ```
   https://192.168.10.8:5173/local-login
   ```
   The email and password fields appear immediately — no Clerk button,
   no modal covering them. Do not use the plain `/` address for other users.

Clerk still works on this PC at `https://localhost:5173`.

## First time on each PC

The app uses a self-signed local certificate. Open:

```
https://192.168.10.8:5173
```

(not `http://...` — port 5173 is HTTPS only). When the browser shows the
certificate warning:

- **Chrome / Edge:** Advanced → **Proceed to 192.168.10.8 (unsafe)**
- **Firefox:** Advanced → **Accept the Risk and Continue**
- **Safari:** Show Details → **visit this website**

To stop the warning appearing again, run `trust-cert.cmd` **as Administrator**
on that PC (it installs the certificate into Windows Trusted Root).

## If a device has a stuck sign-in or the Clerk modal is covering the page

Go straight to:

```
https://192.168.10.8:5173/local-login?reset=1
```

This route never loads Clerk, so no modal can appear. `?reset=1` also clears
any stale session.

## If the IP address changes

On the host PC run `npm run cert:generate`, then update the certificate on the
other PCs (re-run `trust-cert.cmd`).
