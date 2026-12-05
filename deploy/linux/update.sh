#!/usr/bin/env bash
# Update Current RMS Ops to the latest version from GitHub.
#   sudo bash deploy/linux/update.sh
# Stops the app, backs up the database, pulls (fast-forward only), rebuilds,
# starts again. .env, data/ and the certificate are left untouched.
set -euo pipefail
APP_USER=crmops
SERVICE=currentrms-ops
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
step() { printf '\n\033[36m==> %s\033[0m\n' "$1"; }
fail() { printf '\n\033[31mERROR: %s\033[0m\n' "$1"; exit 1; }
[[ $EUID -eq 0 ]] || fail "Run with sudo."
cd "$ROOT"
as_app() { sudo -u "$APP_USER" -H env HOME="$ROOT" "$@"; }

step "Stopping the app"
systemctl stop $SERVICE

step "Backing up the database first"
as_app node --disable-warning=ExperimentalWarning server/dist/cli/backup.js

step "Getting the latest code"
if ! as_app git -c safe.directory="$ROOT" pull --ff-only; then
  systemctl start $SERVICE
  fail "git pull failed (local changes on the server?). The previous version was started again."
fi

step "Installing dependencies and building"
as_app npm ci --no-audit --no-fund || fail "npm ci failed. Fix it, then run this again."
as_app npm run build || fail "Build failed. Fix it, then run this again."

# Pick up any changes to the unit files.
NODE="$(command -v node)"
sed -e "s|@ROOT@|$ROOT|g" -e "s|@NODE@|$NODE|g" -e "s|@USER@|$APP_USER|g" deploy/linux/currentrms-ops.service > /etc/systemd/system/$SERVICE.service
systemctl daemon-reload

step "Starting the app"
systemctl start $SERVICE
for _ in $(seq 1 40); do
  sleep 3
  if curl -fsS http://127.0.0.1:4000/health >/dev/null 2>&1; then printf '\n\033[32mUpdated and running.\033[0m\n'; exit 0; fi
done
fail "The app did not answer within 2 minutes. See: journalctl -u $SERVICE -n 100"
