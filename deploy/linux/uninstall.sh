#!/usr/bin/env bash
# Remove the Current RMS Ops services and firewall rule. Keeps the code,
# .env, data/ and backups/ (delete the folder yourself if you want them gone).
#   sudo bash deploy/linux/uninstall.sh
set -euo pipefail
SERVICE=currentrms-ops
[[ $EUID -eq 0 ]] || { echo "Run with sudo."; exit 1; }
systemctl disable --now $SERVICE $SERVICE-backup.timer 2>/dev/null || true
rm -f /etc/systemd/system/$SERVICE.service /etc/systemd/system/$SERVICE-backup.service /etc/systemd/system/$SERVICE-backup.timer
systemctl daemon-reload
if command -v ufw &>/dev/null; then
  while ufw status numbered | grep -q "CurrentRMS Ops"; do
    n="$(ufw status numbered | grep "CurrentRMS Ops" | head -1 | sed 's/^\[ *\([0-9]*\)\].*/\1/')"
    yes | ufw delete "$n" >/dev/null
  done
fi
echo "Removed. Files and data are still in $(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)."
