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

# One-time move from port 4443 to 443 (addresses without a port number).
if grep -qE '^HTTPS_PORT=4443[[:space:]]*$' .env; then
  step "Moving HTTPS from port 4443 to 443"
  sed -i -E -e 's/^HTTPS_PORT=4443.*/HTTPS_PORT=443/' -e '/^(PUBLIC_BASE_URL|FRONTEND_BASE_URL)=/s/:4443//' .env
  IP="$(hostname -I | awk '{print $1}')"
  if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
    SUBNET="$(ip -o -f inet addr show | awk -v ip="$IP" '$4 ~ "^"ip"/" {print $4}' | head -1)"
    NET="$(python3 -c "import ipaddress,sys;print(ipaddress.ip_interface(sys.argv[1]).network)" "$SUBNET" 2>/dev/null || echo "")"
    if [[ -n "$NET" ]]; then
      ufw allow from "$NET" to any port 443 proto tcp comment "CurrentRMS Ops"
      ufw --force delete allow from "$NET" to any port 4443 proto tcp >/dev/null 2>&1 || true
    else
      ufw allow 443/tcp comment "CurrentRMS Ops"
      ufw --force delete allow 4443/tcp >/dev/null 2>&1 || true
    fi
  fi
  echo "  New address: https://$IP/local-login"
fi

# One-time switch to the office CA: devices install it once and later
# certificate renewals no longer bring back the browser warning.
if [[ ! -f data/office-ca.pem ]]; then
  step "Creating the office CA and a new HTTPS certificate"
  IP="$(hostname -I | awk '{print $1}')"; HOST="$(hostname)"
  as_app npm run cert:generate -w server -- "$IP" "$HOST" "$HOST.local"
  chmod 600 data/key.pem data/office-ca-key.pem
  cp data/office-ca.pem "$ROOT/office-ca.crt" && chown "$APP_USER:$APP_USER" "$ROOT/office-ca.crt" && chmod 644 "$ROOT/office-ca.crt"
  echo "  Install it once on each PC/phone: https://$IP/office-ca.crt"
fi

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
