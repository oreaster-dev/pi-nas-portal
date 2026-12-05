#!/usr/bin/env bash
# Removes ONLY Pi NAS Portal's own files and services.
# Never touches: your data, /etc/samba, Samba state, users/groups beyond
# the dedicated "pinas" service account (kept unless --purge-account).
set -euo pipefail

APP_USER="pinas"
PURGE_ACCOUNT=0
PURGE_DATA=0
[[ "${1:-}" == "--purge-account" ]] && PURGE_ACCOUNT=1
[[ "${1:-}" == "--purge-data" ]] && PURGE_DATA=1

[[ $EUID -eq 0 ]] || { echo "Run with sudo" >&2; exit 1; }

echo "Stopping and removing the portal service (Samba is untouched)..."
systemctl disable --now pi-nas-portal 2>/dev/null || true
rm -f /etc/systemd/system/pi-nas-portal.service
systemctl daemon-reload

echo "Removing application files..."
rm -rf /opt/pi-nas-portal

if [[ "$PURGE_DATA" -eq 1 ]]; then
  echo "Removing portal data (accounts DB, thumbnail cache, config backups)..."
  rm -rf /var/lib/pi-nas-portal /etc/pi-nas-portal
else
  echo "Keeping /var/lib/pi-nas-portal and /etc/pi-nas-portal (use --purge-data to remove)"
fi

rm -f /etc/sudoers.d/pi-nas-portal

if [[ "$PURGE_ACCOUNT" -eq 1 ]]; then
  userdel "$APP_USER" 2>/dev/null || true
  echo "Removed service account '${APP_USER}'"
else
  echo "Keeping service account '${APP_USER}' (use --purge-account to remove)"
fi

echo "Done. Your NAS data and Samba configuration were not modified."
