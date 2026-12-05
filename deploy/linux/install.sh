#!/usr/bin/env bash
# Install Current RMS Ops as a systemd service on Ubuntu (22.04 / 24.04).
#
#   sudo bash deploy/linux/install.sh [--extra-names "ops.office.lan other.name"] [--keep-certificate]
#
# Run from the project folder (normally /opt/currentrms-ops). It:
#   1. checks Node.js (22.5+) and .env
#   2. creates the unprivileged service user "crmops" and locks down file permissions
#   3. installs dependencies and builds (as crmops)
#   4. creates an HTTPS certificate for this server's IP and hostname
#   5. installs systemd units: the app, and a nightly backup timer (02:00)
#   6. opens HTTPS (443) to the local network in ufw, if ufw is active
#   7. starts the app and checks it answers
set -euo pipefail

APP_USER=crmops
SERVICE=currentrms-ops
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
EXTRA_NAMES=""
KEEP_CERT=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --extra-names) EXTRA_NAMES="$2"; shift 2 ;;
    --keep-certificate) KEEP_CERT=1; shift ;;
    *) echo "Unknown option: $1"; exit 1 ;;
  esac
done

step() { printf '\n\033[36m==> %s\033[0m\n' "$1"; }
fail() { printf '\n\033[31mERROR: %s\033[0m\n' "$1"; exit 1; }

[[ $EUID -eq 0 ]] || fail "Run with sudo: sudo bash deploy/linux/install.sh"
# The service user cannot enter personal home folders (they are 750 on
# Ubuntu), and the service is sandboxed away from /home anyway.
case "$ROOT" in
  /home/*|/root/*) fail "The app is in $ROOT, inside a home folder, which the service can't use.
Move it to /opt and run the installer from there:
  sudo mv \"$ROOT\" /opt/currentrms-ops
  cd /opt/currentrms-ops && sudo bash deploy/linux/install.sh" ;;
esac
cd "$ROOT"
[[ -f package-lock.json ]] || fail "package-lock.json is missing — the copy of the code is incomplete. Clone it again with git."

step "Checking Node.js and .env"
NODE="$(command -v node || true)"
[[ -n "$NODE" ]] || fail "Node.js is not installed. See docs/DEPLOY-UBUNTU.md step 2."
VER="$("$NODE" --version | sed 's/^v//')"
MAJ="${VER%%.*}"; MIN="$(echo "$VER" | cut -d. -f2)"
if (( MAJ < 22 || (MAJ == 22 && MIN < 5) )); then fail "Node.js $VER is too old; 22.5 or newer is required (built-in SQLite)."; fi
echo "Node.js $VER at $NODE"
[[ -f .env ]] || fail ".env is missing. Copy it from the current PC, or create it from .env.example."
grep -q '^CURRENT_RMS_API_KEY=.\+' .env || fail ".env has no CURRENT_RMS_API_KEY."

step "Service user and permissions"
if ! id "$APP_USER" &>/dev/null; then
  useradd --system --home-dir "$ROOT" --no-create-home --shell /usr/sbin/nologin "$APP_USER"
  echo "Created system user $APP_USER"
fi
mkdir -p data logs backups
chown -R "$APP_USER:$APP_USER" "$ROOT"
chmod 750 "$ROOT"
chmod 700 data backups
chmod 600 .env
echo ".env and data/ readable by $APP_USER only"

step "Installing dependencies and building (a few minutes)"
sudo -u "$APP_USER" -H env HOME="$ROOT" npm ci --no-audit --no-fund
sudo -u "$APP_USER" -H env HOME="$ROOT" npm run build

IP="$(hostname -I | awk '{print $1}')"
HOST="$(hostname)"
if [[ $KEEP_CERT -eq 1 && -f data/cert.pem && -f data/key.pem && -f data/office-ca.pem ]]; then
  step "Keeping the existing certificate"
else
  step "Creating the HTTPS certificate for $IP, $HOST ${EXTRA_NAMES}"
  # shellcheck disable=SC2086
  sudo -u "$APP_USER" -H env HOME="$ROOT" npm run cert:generate -w server -- "$IP" "$HOST" "$HOST.local" $EXTRA_NAMES
fi
chmod 600 data/key.pem
chmod 600 data/office-ca-key.pem
cp data/office-ca.pem "$ROOT/office-ca.crt" && chown "$APP_USER:$APP_USER" "$ROOT/office-ca.crt" && chmod 644 "$ROOT/office-ca.crt"

step "Production settings in .env"
setenv() { # setenv KEY VALUE — only if the key is missing or empty
  if ! grep -q "^$1=.\+" .env; then
    if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else echo "$1=$2" >> .env; fi
    echo "  set $1=$2"
  fi
}
setenv HTTP_HOST 127.0.0.1
setenv HTTPS_PORT 443
setenv PUBLIC_BASE_URL "https://$IP"
setenv FRONTEND_BASE_URL "https://$IP"
setenv CURRENT_RMS_TIME_ZONE Asia/Dubai

step "Installing systemd units"
sed -e "s|@ROOT@|$ROOT|g" -e "s|@NODE@|$NODE|g" -e "s|@USER@|$APP_USER|g" deploy/linux/currentrms-ops.service > /etc/systemd/system/$SERVICE.service
sed -e "s|@ROOT@|$ROOT|g" -e "s|@NODE@|$NODE|g" -e "s|@USER@|$APP_USER|g" deploy/linux/currentrms-ops-backup.service > /etc/systemd/system/$SERVICE-backup.service
cp deploy/linux/currentrms-ops-backup.timer /etc/systemd/system/$SERVICE-backup.timer
systemctl daemon-reload
systemctl enable --now $SERVICE-backup.timer
systemctl enable $SERVICE
systemctl restart $SERVICE

if command -v ufw &>/dev/null && ufw status | grep -q "Status: active"; then
  step "Firewall (ufw): HTTPS 443 from the local network only"
  SUBNET="$(ip -o -f inet addr show | awk -v ip="$IP" '$4 ~ "^"ip"/" {print $4}' | head -1)"
  NET="$(python3 -c "import ipaddress,sys;print(ipaddress.ip_interface(sys.argv[1]).network)" "$SUBNET" 2>/dev/null || echo "")"
  if [[ -n "$NET" ]]; then ufw allow from "$NET" to any port 443 proto tcp comment "CurrentRMS Ops"; else ufw allow 443/tcp comment "CurrentRMS Ops"; fi
else
  echo "ufw is not active — see docs/DEPLOY-UBUNTU.md (Security) to turn it on."
fi

step "Starting and checking"
for _ in $(seq 1 40); do
  sleep 3
  if curl -fsS http://127.0.0.1:4000/health >/dev/null 2>&1; then
    printf '\n\033[32mRunning.\033[0m Share this address:\n  https://%s/local-login\n\n' "$IP"
    echo "Logs:    journalctl -u $SERVICE -f"
    echo "Office CA for PCs/phones: https://$IP/office-ca.crt (install once as a trusted root)"
    exit 0
  fi
done
fail "The app did not answer within 2 minutes. See: journalctl -u $SERVICE -n 100"
