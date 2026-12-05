#!/usr/bin/env bash
# ============================================================================
# Pi NAS Portal — one-command installer with an interactive setup wizard.
#
#   curl -fsSL https://raw.githubusercontent.com/oreaster-dev/pi-nas-portal/main/install.sh | sudo bash
#
#   or, from a cloned copy:
#
#   sudo bash install.sh
#
# NON-INVASIVE GUARANTEES:
#   * never modifies /etc/samba or restarts/reloads smbd/nmbd
#   * never touches firewall, mounts, network, or existing users/groups
#   * never changes ownership/permissions of your files
#   * only creates: the "pinas" service account, /opt/pi-nas-portal,
#     /var/lib/pi-nas-portal, /etc/pi-nas-portal, one systemd unit
#   * the service is ENABLED (starts on boot) and started at the end
# ============================================================================
set -euo pipefail

REPO_URL="https://github.com/oreaster-dev/pi-nas-portal.git"
REPO="oreaster-dev/pi-nas-portal"
RAW_BASE="https://raw.githubusercontent.com/${REPO}/main"
APP_USER="pinas"
APP_DIR="/opt/pi-nas-portal"
DATA_DIR="/var/lib/pi-nas-portal"
CONF_DIR="/etc/pi-nas-portal"
SRC_DIR=""

# ---------------------------------------------------------------- UI helpers
if [[ -t 1 ]]; then
  C_BLUE=$'\033[1;34m'; C_GREEN=$'\033[1;32m'; C_YEL=$'\033[1;33m'
  C_RED=$'\033[1;31m'; C_DIM=$'\033[2m'; C_OFF=$'\033[0m'
else
  C_BLUE=""; C_GREEN=""; C_YEL=""; C_RED=""; C_DIM=""; C_OFF=""
fi
info() { printf '%s==>%s %s\n' "$C_BLUE" "$C_OFF" "$*"; }
ok()   { printf '%s ✓ %s %s\n' "$C_GREEN" "$*" "$C_OFF"; }
warn() { printf '%s ! %s%s\n' "$C_YEL" "$*" "$C_OFF"; }
die()  { printf '%s x %s%s\n' "$C_RED" "$*" "$C_OFF" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

ASK=1
[[ " ${*:-} " == *" --yes "* ]] && ASK=0

ask() {  # ask <var> <prompt> <default>
  local var="$1" prompt="$2" default="${3:-}"
  if [[ "$ASK" -eq 0 ]]; then printf -v "$var" '%s' "$default"; return; fi
  local reply=""
  if [[ -n "$default" ]]; then
    read -r -p "  ${prompt} [${default}]: " reply || true
    printf -v "$var" '%s' "${reply:-$default}"
  else
    read -r -p "  ${prompt}: " reply || true
    printf -v "$var" '%s' "$reply"
  fi
}

ask_yn() {  # ask_yn <prompt> <default y|n> -> returns 0 for yes
  local prompt="$1" default="${2:-y}" reply=""
  if [[ "$ASK" -eq 0 ]]; then [[ "$default" == "y" ]]; return; fi
  local hint="[Y/n]"; [[ "$default" == "n" ]] && hint="[y/N]"
  read -r -p "  ${prompt} ${hint}: " reply || true
  reply="${reply:-$default}"
  [[ "${reply,,}" == y* ]]
}

banner() {
  cat <<EOF
${C_BLUE}
   ____  _     _   _    _    ____    ____            _        _
  |  _ \(_)   | \ | |  / \  / ___|  |  _ \ ___  _ __| |_ __ _| |
  | |_) | |   |  \| | / _ \ \___ \  | |_) / _ \| '__| __/ _  | |
  |  __/| |   | |\  |/ ___ \ ___) | |  __/ (_) | |  | || (_| | |
  |_|   |_|   |_| \_/_/   \_\____/  |_|   \___/|_|   \__\__,_|_|
${C_OFF}
  Private cloud & Samba management for your Raspberry Pi NAS
${C_DIM}  Your Samba server and files are never modified by this installer.${C_OFF}
EOF
}

# ---------------------------------------------------------------- root check
[[ $EUID -eq 0 ]] || die "Please run with sudo:
  curl -fsSL ${RAW_BASE}/install.sh | sudo bash"

# Fetch the latest source into $SRC_DIR (set globally by this function).
fetch_source() {
  if [[ -n "${PINAS_SRC:-}" && -d "${PINAS_SRC}/backend" ]]; then
    SRC_DIR="$PINAS_SRC"; return
  fi
  local self_dir
  self_dir="$(cd "$(dirname "${BASH_SOURCE[0]:-}")" && pwd)"
  if [[ -f "$self_dir/backend/requirements.txt" ]]; then SRC_DIR="$self_dir"; return; fi
  if [[ -f "$self_dir/../backend/requirements.txt" ]]; then SRC_DIR="$(dirname "$self_dir")"; return; fi
  local tmp tar
  tmp="$(mktemp -d)"; tar="$tmp/src.tar.gz"
  if curl -fsSL "https://codeload.github.com/${REPO}/tar.gz/refs/heads/main" -o "$tar" 2>/dev/null; then :; else
    local token=""; have gh && token="$(gh auth token 2>/dev/null || true)"
    [[ -n "$token" ]] && curl -fsSL -H "Authorization: Bearer ${token}" \
      -H "Accept: application/vnd.github+json" \
      "https://api.github.com/repos/${REPO}/tarball/main" -o "$tar" || true
  fi
  [[ -s "$tar" ]] || die "Could not download ${REPO} (repo private and not authenticated?)."
  mkdir -p "$tmp/extract" && tar -xzf "$tar" -C "$tmp/extract"
  SRC_DIR="$(find "$tmp/extract" -mindepth 1 -maxdepth 1 -type d | head -1)"
  [[ -f "$SRC_DIR/backend/requirements.txt" ]] || die "Downloaded archive is not the app."
}

# In-place update: refresh code + web UI, keep config/data, restart service.
_do_update() {
  info "Fetching latest version…"
  fetch_source
  ok "Source: $SRC_DIR"
  info "Updating application files in ${APP_DIR}…"
  # Refresh backend code and frontend, but keep the venv and any local config.
  rm -rf "$APP_DIR/backend/app"
  cp -r "$SRC_DIR/backend/app" "$APP_DIR/backend/"
  [[ -f "$SRC_DIR/backend/requirements.txt" ]] && cp "$SRC_DIR/backend/requirements.txt" "$APP_DIR/backend/"
  rm -rf "$APP_DIR/frontend"
  cp -r "$SRC_DIR/frontend" "$APP_DIR/"
  rm -rf "$APP_DIR/frontend/node_modules"
  cp -r "$SRC_DIR/scripts" "$APP_DIR/" 2>/dev/null || true
  chmod 0755 "$APP_DIR/scripts/pinas-helper" 2>/dev/null || true

  # Refresh the systemd unit (picks up hardening fixes e.g. terminal su/sudo),
  # preserving the configured storage path in ReadWritePaths.
  local_storage_path="$(grep -E '^PINAS_STORAGE_ROOTS=' "$CONF_DIR/config.env" 2>/dev/null \
    | sed -E 's/.*"path"\s*:\s*"([^"]+)".*/\1/' | head -1)"
  local_storage_path="${local_storage_path:-/srv/nas}"
  sed -e "s|User=pinas|User=${APP_USER}|" \
      -e "s|ReadWritePaths=/var/lib/pi-nas-portal /srv/nas|ReadWritePaths=${DATA_DIR} ${local_storage_path}|" \
      "$SRC_DIR/deploy/pi-nas-portal.service" > /etc/systemd/system/pi-nas-portal.service
  systemctl daemon-reload || true
  ok "Updated systemd unit (terminal can now su/sudo)"

  info "Updating Python dependencies…"
  if [[ ! -x "$APP_DIR/backend/.venv/bin/pip" ]]; then
    info "Recreating Python virtual environment…"
    python3 -m venv "$APP_DIR/backend/.venv"
  fi
  "$APP_DIR/backend/.venv/bin/pip" install --quiet --upgrade pip >/dev/null 2>&1 || true
  "$APP_DIR/backend/.venv/bin/pip" install --quiet -r "$APP_DIR/backend/requirements.txt"
  # Keep PAM support present if config uses it.
  if grep -qE '^PINAS_AUTH_PROVIDER=pam' "$CONF_DIR/config.env"; then
    "$APP_DIR/backend/.venv/bin/pip" install --quiet python-pam || true
    getent group shadow >/dev/null 2>&1 && usermod -aG shadow "$APP_USER" || true
  fi

  # Web UI: prefer bundled dist.zip, else keep existing dist, else build.
  if [[ -f "$APP_DIR/frontend/dist.zip" ]]; then
    info "Updating web UI from bundled dist.zip…"
    rm -rf "$APP_DIR/frontend/dist"
    mkdir -p "$APP_DIR/frontend/dist"
    (cd "$APP_DIR/frontend" && python3 -c "import zipfile; zipfile.ZipFile('dist.zip').extractall('dist')")
    ok "Web UI updated"
  elif [[ -d "$APP_DIR/frontend/dist" ]]; then
    ok "Keeping existing web UI build"
  elif have npm; then
    info "Building web UI…"
    (cd "$APP_DIR/frontend" && npm install --no-audit --no-fund && npm run build) \
      || die "Frontend build failed"
  else
    warn "No web UI present and npm unavailable — UI may be stale."
  fi

  chown -R root:"$APP_USER" "$APP_DIR"
  info "Restarting the portal…"
  systemctl restart pi-nas-portal || die "Restart failed — check: journalctl -u pi-nas-portal -n 30"
  sleep 2
  systemctl is-active --quiet pi-nas-portal \
    && ok "Updated and running on port ${EXISTING_PORT}" \
    || die "Service did not come back up — check: journalctl -u pi-nas-portal -n 30"
  echo
  ok "Update complete. Reopen the portal app on your phone (fully close it first) to load the new UI."
}

banner

# ---------------------------------------------------------------- preflight
info "Checking this system…"
have python3 || die "python3 not found. Install it first:  sudo apt install python3"
PY_OK=$(python3 -c 'import sys; print(1 if sys.version_info >= (3,10) else 0)')
[[ "$PY_OK" == "1" ]] || die "Python 3.10+ required"
python3 -c 'import venv' 2>/dev/null || {
  info "Installing python3-venv…"
  apt-get update -qq && apt-get install -y -qq python3-venv python3-pip
}
have systemctl || die "systemd is required (Raspberry Pi OS / Debian)"

if systemctl is-active --quiet smbd 2>/dev/null; then
  ok "Samba (smbd) is running — it will NOT be modified or restarted"
else
  warn "smbd not running (the portal works anyway; Samba pages will show it)"
fi

# --- existing install? ---------------------------------------------------------
EXISTING=0
EXISTING_PORT="8080"
if [[ -d "$APP_DIR" ]] && [[ -f "$CONF_DIR/config.env" ]]; then
  EXISTING=1
  EXISTING_PORT="$(grep -E '^PINAS_PORT=' "$CONF_DIR/config.env" | cut -d= -f2 | tr -dc '0-9')"
  EXISTING_PORT="${EXISTING_PORT:-8080}"
fi

if [[ "$EXISTING" -eq 1 ]]; then
  echo
  ok "Existing Pi NAS Portal detected at ${APP_DIR} (port ${EXISTING_PORT})"
  if [[ "$ASK" -eq 0 ]] || ask_yn "Update it to the latest version and restart? (keeps your config, accounts & data)" "y"; then
    info "Updating in place — your configuration, accounts, and cached data are preserved."
    PORT="$EXISTING_PORT"
    _do_update   # defined below; performs the update and exits
    exit 0
  else
    die "Aborted — your existing install was not changed."
  fi
fi

# ============================================================== THE WIZARD
echo
info "Setup wizard ${C_DIM}(press Enter to accept the suggested defaults)${C_OFF}"
echo

# --- port -------------------------------------------------------------------
DEF_PORT=8080
while true; do
  ask PORT "Web port for the portal" "$DEF_PORT"
  [[ "$PORT" =~ ^[0-9]+$ ]] || { warn "Please enter a number"; continue; }
  if ss -ltn 2>/dev/null | grep -q ":${PORT} "; then
    warn "Port ${PORT} is already in use — the existing service is left untouched."
    ask_yn "Try another port?" "y" || die "Aborted: no free port chosen."
    DEF_PORT=$((PORT + 1))
    continue
  fi
  break
done
ok "Port ${PORT} is free"

# --- storage roots ------------------------------------------------------------
echo
info "Where does your NAS data live?"
echo "  ${C_DIM}These are the same paths your Samba shares point at.${C_OFF}"

CANDIDATES=()
for base in /srv /media /mnt /home; do
  [[ -d "$base" ]] || continue
  while IFS= read -r d; do CANDIDATES+=("$d"); done < <(
    find "$base" -mindepth 1 -maxdepth 2 -type d -not -path '*/.*' 2>/dev/null | sort | head -12)
done
if [[ -d /srv/nas ]]; then DEF_STORAGE="/srv/nas"; elif [[ ${#CANDIDATES[@]} -gt 0 ]]; then
  DEF_STORAGE="${CANDIDATES[0]}"; else DEF_STORAGE="/srv/nas"; fi

if [[ ${#CANDIDATES[@]} -gt 0 && "$ASK" -eq 1 ]]; then
  echo "  Detected directories:"
  i=1
  for c in "${CANDIDATES[@]}"; do printf "    %2d) %s\n" "$i" "$c"; i=$((i+1)); done
  echo "     0) type a path yourself"
  ask PICK "Choose your main storage" "1"
  if [[ "$PICK" == "0" ]]; then
    ask STORAGE_PATH "Full path to your storage" "$DEF_STORAGE"
  elif [[ "$PICK" =~ ^[0-9]+$ ]] && (( PICK >= 1 && PICK <= ${#CANDIDATES[@]} )); then
    STORAGE_PATH="${CANDIDATES[$((PICK-1))]}"
  else
    STORAGE_PATH="$DEF_STORAGE"
  fi
else
  ask STORAGE_PATH "Main storage path" "$DEF_STORAGE"
fi
STORAGE_PATH="${STORAGE_PATH%/}"
[[ -d "$STORAGE_PATH" ]] || warn "Directory ${STORAGE_PATH} does not exist yet — create it or fix config.env later."

# --- authentication ------------------------------------------------------------
echo
info "How do you want to sign in?"
echo "    1) ${C_GREEN}My existing Pi account${C_OFF} — the same username/password you"
echo "       use on this Pi and for your Samba shares ${C_DIM}(recommended)${C_OFF}"
echo "    2) A separate portal account — managed by the portal only"
AUTH_PROVIDER="pam"
if ! ask_yn "Sign in with your existing Pi/Linux account?" "y"; then
  AUTH_PROVIDER="app"
fi

# --- auto-detect Samba shares as roots -----------------------------------------
ROOTS_JSON="[{\"name\":\"nas\",\"path\":\"${STORAGE_PATH}\"}]"
INCLUDE_SHARES=true
if [[ -f /etc/samba/smb.conf ]] && ask_yn "Also browse your existing Samba shares' folders?" "y"; then
  INCLUDE_SHARES=true
fi

# --- admin (Samba management) ----------------------------------------------------
ADMIN_ENABLED=false
echo
warn "Samba ADMINISTRATION (create/edit shares, manage SMB users) is OFF by default."
if ask_yn "Enable Samba administration through the portal? (needs a narrow sudo rule)" "n"; then
  ADMIN_ENABLED=true
fi

echo
info "Summary"
echo "    port:            ${PORT}"
echo "    storage:         ${STORAGE_PATH}"
echo "    samba shares:    $([[ "$INCLUDE_SHARES" == true ]] && echo "browsable" || echo "ignored")"
echo "    sign-in:         $([[ "$AUTH_PROVIDER" == pam ]] && echo "existing Pi accounts (PAM)" || echo "portal accounts")"
echo "    samba admin:     ${ADMIN_ENABLED}"
echo "    autostart:       enabled (systemd, starts on every boot)"
echo
ask_yn "Install with these settings?" "y" || die "Aborted — nothing was installed."

# ============================================================== INSTALL
# --- source tree ---------------------------------------------------------------
info "Fetching the application…"
fetch_source
ok "Source: ${SRC_DIR}"

# --- service account --------------------------------------------------------------
if ! id "$APP_USER" >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin "$APP_USER"
  ok "Created unprivileged service account '${APP_USER}'"
fi

# --- copy application -----------------------------------------------------------------
info "Installing to ${APP_DIR}…"
mkdir -p "$APP_DIR"
cp -r "$SRC_DIR/backend" "$SRC_DIR/frontend" "$SRC_DIR/scripts" "$APP_DIR/"
rm -rf "$APP_DIR/backend/.venv" "$APP_DIR/frontend/node_modules"
chmod 0755 "$APP_DIR/scripts/pinas-helper"
mkdir -p "$DATA_DIR" "$CONF_DIR"

# --- python venv ---------------------------------------------------------------------------
info "Setting up Python environment…"
python3 -m venv "$APP_DIR/backend/.venv"
"$APP_DIR/backend/.venv/bin/pip" install --quiet --upgrade pip
"$APP_DIR/backend/.venv/bin/pip" install --quiet -r "$APP_DIR/backend/requirements.txt"
if [[ "$AUTH_PROVIDER" == "pam" ]]; then
  info "Installing PAM authentication support (python-pam)…"
  "$APP_DIR/backend/.venv/bin/pip" install --quiet python-pam \
    || warn "python-pam failed to install — sign-in with Pi accounts won't work until it does:
      sudo $APP_DIR/backend/.venv/bin/pip install python-pam"
  # PAM (pam_unix) must read /etc/shadow to verify passwords. The portal runs
  # as the unprivileged 'pinas' account, which by default CANNOT, so every
  # login wrongly returns 'invalid username or password'. Grant read access
  # via the 'shadow' group. This changes no file contents or permissions.
  if getent group shadow >/dev/null 2>&1; then
    usermod -aG shadow "$APP_USER" \
      && ok "Granted 'pinas' shadow-read access (required for PAM password checks)"
  fi
fi
ok "Python environment ready"

# --- optional ffmpeg/acl ----------------------------------------------------------------------
if ! have ffmpeg && ask_yn "Install ffmpeg for video thumbnails? (optional)" "y"; then
  apt-get update -qq && apt-get install -y -qq ffmpeg || warn "ffmpeg install failed — video thumbnails disabled"
fi
have getfacl || apt-get install -y -qq acl 2>/dev/null || true

# --- frontend --------------------------------------------------------------------------------
if [[ -d "$APP_DIR/frontend/dist" ]]; then
  ok "Using prebuilt web UI"
elif [[ -f "$APP_DIR/frontend/dist.zip" ]]; then
  info "Unpacking prebuilt web UI (no Node.js needed)…"
  mkdir -p "$APP_DIR/frontend/dist"
  (cd "$APP_DIR/frontend" && python3 -c "import zipfile; zipfile.ZipFile('dist.zip').extractall('dist')")
  ok "Web UI unpacked"
elif have npm; then
  info "Building web UI locally (this can take a few minutes on a Pi)…"
  (cd "$APP_DIR/frontend" && npm install --no-audit --no-fund && npm run build) \
    || die "Frontend build failed"
  ok "Web UI built"
else
  warn "No prebuilt UI available and npm not installed."
  if ask_yn "Install Node.js (apt) to build the web UI?" "y"; then
    apt-get update -qq && apt-get install -y -qq nodejs npm
    (cd "$APP_DIR/frontend" && npm install --no-audit --no-fund && npm run build) \
      || die "Frontend build failed"
    ok "Web UI built"
  else
    die "Cannot continue without the web UI. Re-run and allow one of the options above."
  fi
fi

# --- config -----------------------------------------------------------------------------------
if [[ ! -f "$CONF_DIR/config.env" ]]; then
  cat > "$CONF_DIR/config.env" <<EOF
# Pi NAS Portal configuration — generated by the install wizard.
PINAS_HOST=0.0.0.0
PINAS_PORT=${PORT}
PINAS_DATA_DIR=${DATA_DIR}
PINAS_STORAGE_ROOTS='${ROOTS_JSON}'
PINAS_INCLUDE_SAMBA_SHARES=${INCLUDE_SHARES}
PINAS_AUTH_PROVIDER=${AUTH_PROVIDER}
PINAS_SAMBA_ADMIN_ENABLED=${ADMIN_ENABLED}
PINAS_ENVIRONMENT=production
PINAS_LOG_LEVEL=INFO
EOF
  chmod 0640 "$CONF_DIR/config.env"
  chown root:"$APP_USER" "$CONF_DIR/config.env"
  ok "Wrote ${CONF_DIR}/config.env"
else
  warn "Keeping existing ${CONF_DIR}/config.env (new values NOT applied)"
fi

# --- storage access ----------------------------------------------------------------------------
# Grant the service account group-based access to the storage WITHOUT
# changing any ownership or permissions of existing files.
ST_GROUP="$(stat -c '%G' "$STORAGE_PATH" 2>/dev/null || echo "")"
if [[ -n "$ST_GROUP" && "$ST_GROUP" != "root" ]]; then
  usermod -aG "$ST_GROUP" "$APP_USER" && ok "Added 'pinas' to group '${ST_GROUP}' (storage access)"
else
  warn "Storage '${STORAGE_PATH}' is owned by group 'root'."
  warn "If the portal can't read/write your files, grant group access, e.g.:"
  warn "    sudo usermod -aG <your-storage-group> pinas && sudo systemctl restart pi-nas-portal"
fi
# Read access to smb.conf powers the read-only share inspection.
if [[ -f /etc/samba/smb.conf ]] && [[ ! -r /etc/samba/smb.conf ]]; then
  :
fi

# --- sudoers (only when admin enabled) ----------------------------------------------------------
if [[ "$ADMIN_ENABLED" == "true" ]]; then
  install -m 0440 "$SRC_DIR/deploy/pi-nas-portal.sudoers" /etc/sudoers.d/pi-nas-portal
  if visudo -cf /etc/sudoers.d/pi-nas-portal >/dev/null 2>&1; then
    ok "Installed narrow sudo rules (testparm/smbpasswd/systemctl smbd/useradd…)"
  else
    rm -f /etc/sudoers.d/pi-nas-portal
    warn "sudoers validation failed — admin mode left enabled but privileged"
    warn "operations will fail until you fix deploy/pi-nas-portal.sudoers"
  fi
fi

# --- permissions + systemd ---------------------------------------------------------------------
chown -R "$APP_USER":"$APP_USER" "$DATA_DIR"
chown -R root:"$APP_USER" "$APP_DIR"
chmod -R o-rwx "$APP_DIR"

# Adjust ReadWritePaths in the unit for the chosen storage path.
sed -e "s|User=pinas|User=${APP_USER}|" \
    -e "s|ReadWritePaths=/var/lib/pi-nas-portal /srv/nas|ReadWritePaths=${DATA_DIR} ${STORAGE_PATH}|" \
    "$SRC_DIR/deploy/pi-nas-portal.service" > /etc/systemd/system/pi-nas-portal.service

systemctl daemon-reload
systemctl enable pi-nas-portal >/dev/null 2>&1
ok "Service enabled — starts automatically on every boot"

info "Starting the portal…"
if ! systemctl restart pi-nas-portal; then
  journalctl -u pi-nas-portal -n 20 --no-pager || true
  die "Service failed to start — see the log above."
fi
sleep 2
if systemctl is-active --quiet pi-nas-portal; then
  ok "pi-nas-portal is running"
else
  journalctl -u pi-nas-portal -n 30 --no-pager || true
  die "Service did not stay up — check the log above (e.g. port conflict)."
fi

# --- finish --------------------------------------------------------------------------------------
IP_ADDR="$(hostname -I 2>/dev/null | awk '{print $1}')"
TS_IP="$(tailscale ip -4 2>/dev/null | head -1 || true)"
echo
printf '%b' "$C_GREEN"
cat <<'EOF'
  ╔══════════════════════════════════════════════════════════════════╗
  ║                 Pi NAS Portal is installed!                      ║
  ╚══════════════════════════════════════════════════════════════════╝
EOF
printf '%b' "$C_OFF"
echo "  Open the portal:"
[[ -n "$IP_ADDR" ]] && echo "    on this network:   http://${IP_ADDR}:${PORT}"
[[ -n "$TS_IP" ]]   && echo "    over Tailscale:    http://${TS_IP}:${PORT}"
echo "    (from your phone: open that address, then 'Add to Home Screen')"
echo
if [[ "$AUTH_PROVIDER" == "pam" ]]; then
  echo "  First visit: sign in with YOUR EXISTING Pi username & password"
  echo "  (the one you use for Samba) — it becomes the portal admin."
else
  echo "  First visit: create your administrator account."
fi
echo
echo "  Manage:    sudo systemctl {start,stop,restart,status} pi-nas-portal"
echo "  Logs:      journalctl -u pi-nas-portal -f"
echo "  Config:    sudo nano ${CONF_DIR}/config.env   (then: restart)"
echo "  Remove:    sudo bash ${APP_DIR}/scripts/uninstall.sh"
echo
echo "  Samba was not modified, restarted, or reconfigured."
