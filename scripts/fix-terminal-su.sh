#!/usr/bin/env bash
# One-time fix: allow the portal's terminal shell to use su/sudo.
# Removes the two hardening flags that block setuid elevation inside the
# service, then restarts the portal. Your files and Samba are untouched.
#   sudo bash scripts/fix-terminal-su.sh
set -euo pipefail
UNIT=/etc/systemd/system/pi-nas-portal.service
[[ $EUID -eq 0 ]] || { echo "Run with sudo"; exit 1; }
[[ -f "$UNIT" ]] || { echo "Unit not found: $UNIT"; exit 1; }
cp -a "$UNIT" "$UNIT.bak.$(date +%s)"
sed -i '/^NoNewPrivileges=/d; /^RestrictSUIDSGID=/d' "$UNIT"
systemctl daemon-reload
systemctl restart pi-nas-portal
sleep 2
if systemctl is-active --quiet pi-nas-portal; then
  echo "Done. The web terminal can now 'su - <you>' / 'sudo' with your password."
else
  echo "Restart failed; restoring backup."
  mv "$UNIT".bak.* "$UNIT" 2>/dev/null || true
  systemctl daemon-reload; systemctl restart pi-nas-portal
  exit 1
fi
