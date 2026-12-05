#!/usr/bin/env bash
# Pi NAS Portal — safe installer for Raspberry Pi OS / Debian.
#
# This script is deliberately NON-INVASIVE:
#   * never touches /etc/samba, never restarts/reloads smbd/nmbd
#   * never changes firewall rules, mounts, or network settings
#   * never modifies existing users, groups, or file permissions
#   * only creates: the "pinas" service account, /opt/pi-nas-portal,
#     /var/lib/pi-nas-portal, /etc/pi-nas-portal, and one systemd unit
#
# Usage: sudo ./scripts/install.sh [--port 8080] [--start] [--skip-build]
set -euo pipefail

APP_USER="pinas"
APP_DIR="/opt/pi-nas-portal"
DATA_DIR="/var/lib/pi-nas-portal"
CONF_DIR="/etc/pi-nas-portal"
PORT="${PINAS_PORT:-8080}"
DO_START=0
SKIP_BUILD=0
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --port) PORT="$2"; shift 2 ;;
    --start) DO_START=1; shift ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

info() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[!]\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m[x]\033[0m %s\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "Run with sudo: sudo ./scripts/install.sh"

# ---------------------------------------------------------------- preflight
info "Preflight checks"
command -v python3 >/dev/null || die "python3 is required"
python3 -c "import venv" 2>/dev/null || die "python3-venv is required: sudo apt install python3-venv"

if ss -ltn 2>/dev/null | grep -q ":${PORT} "; then
  die "Port ${PORT} is already in use. Re-run with --port <free-port> (the existing service is left untouched)."
fi
info "Port ${PORT} is free"

if systemctl is-active --quiet smbd 2>/dev/null; then
  info "Detected running Samba (smbd) — it will NOT be modified or restarted"
else
  warn "smbd not detected as running; the portal works anyway (Samba features will show as unavailable)"
fi

# ---------------------------------------------------------------- service account
if ! id "$APP_USER" >/dev/null 2>&1; then
  info "Creating unprivileged service account '${APP_USER}'"
  useradd --system --no-create-home --shell /usr/sbin/nologin "$APP_USER"
else
  info "Service account '${APP_USER}' already exists"
fi

# ---------------------------------------------------------------- copy application
info "Installing application to ${APP_DIR}"
mkdir -p "$APP_DIR"
cp -r "$SRC_DIR/backend" "$APP_DIR/"
cp -r "$SRC_DIR/frontend" "$APP_DIR/"
cp -r "$SRC_DIR/scripts" "$APP_DIR/"
chmod 0755 "$APP_DIR/scripts/pinas-helper"
rm -rf "$APP_DIR/backend/.venv" "$APP_DIR/frontend/node_modules"

mkdir -p "$DATA_DIR" "$CONF_DIR"

# ---------------------------------------------------------------- python venv
info "Creating Python virtual environment"
python3 -m venv "$APP_DIR/backend/.venv"
"$APP_DIR/backend/.venv/bin/pip" install --quiet --upgrade pip
"$APP_DIR/backend/.venv/bin/pip" install --quiet -r "$APP_DIR/backend/requirements.txt"

# ---------------------------------------------------------------- frontend build
if [[ "$SKIP_BUILD" -eq 0 ]]; then
  if [[ -d "$APP_DIR/frontend/dist" ]]; then
    info "Using prebuilt frontend (dist/)"
  elif command -v npm >/dev/null; then
    info "Building frontend (npm)"
    (cd "$APP_DIR/frontend" && npm install --no-audit --no-fund && npm run build)
  else
    warn "npm not found and no prebuilt frontend/dist present."
    warn "Build on another machine: cd frontend && npm install && npm run build"
    warn "then copy frontend/dist to ${APP_DIR}/frontend/dist — or the API will"
    warn "still work, but the web UI won't be served."
  fi
fi

# ---------------------------------------------------------------- configuration
if [[ ! -f "$CONF_DIR/config.env" ]]; then
  info "Writing default configuration to ${CONF_DIR}/config.env"
  cat > "$CONF_DIR/config.env" <<EOF
# Pi NAS Portal configuration — see config.example.env for all options.
PINAS_HOST=0.0.0.0
PINAS_PORT=${PORT}
PINAS_DATA_DIR=${DATA_DIR}
PINAS_STORAGE_ROOTS=[{"name":"nas","path":"/srv/nas"}]
PINAS_INCLUDE_SAMBA_SHARES=true
PINAS_SAMBA_ADMIN_ENABLED=false
PINAS_AUTH_PROVIDER=app
PINAS_ENVIRONMENT=production
PINAS_LOG_LEVEL=INFO
EOF
  chmod 0640 "$CONF_DIR/config.env"
  chown root:"$APP_USER" "$CONF_DIR/config.env"
  warn "EDIT ${CONF_DIR}/config.env — set PINAS_STORAGE_ROOTS to your real data paths!"
else
  info "Keeping existing ${CONF_DIR}/config.env"
fi

# ---------------------------------------------------------------- permissions
# The service account needs to READ (and for uploads, WRITE) your storage.
# We do NOT chmod anything. Instead we add pinas to the group that owns the
# configured storage root if it isn't world-accessible.
chown -R "$APP_USER":"$APP_USER" "$DATA_DIR"
chown -R root:"$APP_USER" "$APP_DIR"
chmod -R o-rwx "$APP_DIR"

# ---------------------------------------------------------------- systemd unit
info "Installing systemd unit (not started yet)"
sed "s|User=pinas|User=${APP_USER}|" "$SRC_DIR/deploy/pi-nas-portal.service" \
  > /etc/systemd/system/pi-nas-portal.service
systemctl daemon-reload

cat <<EOF

$(info "Installation complete")

Next steps:
  1. Edit the configuration:      sudo nano ${CONF_DIR}/config.env
     - Set PINAS_STORAGE_ROOTS to your actual data directories.
     - Give the '${APP_USER}' account access to your storage, e.g.:
         sudo usermod -aG <storage-group> ${APP_USER}
       (the portal never changes ownership/permissions of your files)
  2. Start the portal:            sudo systemctl enable --now pi-nas-portal
  3. Open:                        http://<pi-address>:${PORT}
     (over WireGuard/Tailscale recommended — do not port-forward publicly)
  4. First visit creates the administrator account.

Optional (only if you want Samba ADMINISTRATION through the portal):
  - Install the sudoers fragment:  sudo install -m 0440 deploy/pi-nas-portal.sudoers /etc/sudoers.d/pi-nas-portal
  - Set PINAS_SAMBA_ADMIN_ENABLED=true in config.env, restart the portal.

Samba was not modified, restarted, or reconfigured by this installer.
EOF

if [[ "$DO_START" -eq 1 ]]; then
  info "Enabling and starting pi-nas-portal"
  systemctl enable --now pi-nas-portal
  systemctl --no-pager --full status pi-nas-portal | head -5 || true
fi
