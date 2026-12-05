# Installing Pi NAS Portal on a Raspberry Pi

Tested target: Raspberry Pi OS (64-bit, Bookworm) on a Pi 4/5 with an existing,
working Samba NAS. Debian/Ubuntu on other hardware works too.

The installer **never** touches Samba, mounts, firewall, network, users, or
file permissions. It only adds the portal itself.

## 1. Dependencies

```bash
sudo apt update
sudo apt install -y python3 python3-venv python3-pip git
# Optional but recommended:
sudo apt install -y ffmpeg          # video thumbnails
sudo apt install -y acl             # ACL viewing/editing (getfacl/setfacl)
# For building the frontend on the Pi (or build elsewhere, see below):
sudo apt install -y nodejs npm      # or Node 18+ via nvm/nodesource
```

Python ≥ 3.10 is required. Node is only needed to *build* the frontend.

## 2. Get the code and install

**Easiest — the wizard** (installs, configures, enables autostart, starts):

```bash
curl -fsSL https://raw.githubusercontent.com/oreaster-dev/pi-nas-portal/main/install.sh | sudo bash
```

> **404 error?** The repository is private, so anonymous `curl` can't fetch it.
> Either make the repo **public** (GitHub → repo → Settings → General →
> Danger Zone → Change visibility), or use an authenticated method:
> ```bash
> git clone https://github.com/oreaster-dev/pi-nas-portal.git   # uses your credentials
> cd pi-nas-portal && sudo bash install.sh
> ```

**Manual (non-wizard) alternative** — clone, then use the plain installer:

```bash
git clone https://github.com/oreaster-dev/pi-nas-portal.git
cd pi-nas-portal
sudo ./scripts/install.sh --port 8080
```

Preflight output reports:
- whether the chosen port is free (fails safe if not — nothing is changed),
- whether Samba is running (informational only).

Useful flags: `--port N` · `--start` (enable+start immediately) ·
`--skip-build` (don't build the frontend on the Pi).

### Building the frontend off-device (recommended for the Pi)

```bash
# on any machine:
cd frontend && npm install && npm run build
# copy dist/ to the Pi, then on the Pi:
sudo ./scripts/install.sh --skip-build
sudo mkdir -p /opt/pi-nas-portal/frontend
sudo cp -r dist /opt/pi-nas-portal/frontend/
```

## 3. Configure

Edit `/etc/pi-nas-portal/config.env`:

```ini
PINAS_PORT=8080
PINAS_STORAGE_ROOTS=[{"name":"nas","path":"/srv/nas"}]
```

Point `PINAS_STORAGE_ROOTS` at your **existing** data directories (the same
paths your shares use). Multiple roots are supported:

```ini
PINAS_STORAGE_ROOTS=[{"name":"media","path":"/srv/media"},{"name":"backups","path":"/mnt/usb/backups","read_only":true}]
```

With `PINAS_INCLUDE_SAMBA_SHARES=true` (default), share paths from smb.conf
are also exposed automatically as read-browseable roots.

See `config.example.env` for every option (upload limits, session TTL,
thumbnails, scan defaults, PAM auth, secure cookies…).

### Granting file access

The portal runs as the unprivileged `pinas` user and **never changes
ownership or permissions** of your files. Give it access via group membership
instead, e.g. if your shares are group `smbusers`:

```bash
sudo usermod -aG smbusers pinas
sudo systemctl restart pi-nas-portal   # group change needs a service restart
```

Read-only works everywhere `pinas` can read; uploads/edits need write access.

## 4. Run

```bash
sudo systemctl enable --now pi-nas-portal
systemctl status pi-nas-portal
journalctl -u pi-nas-portal -f        # logs
```

First visit to `http://<pi>:8080` walks you through creating the administrator
account. You can also create one non-interactively later:

```bash
cd /opt/pi-nas-portal/backend
sudo -u pinas env PINAS_DATA_DIR=/var/lib/pi-nas-portal \
  .venv/bin/python -m app.cli create-admin <username>
```

## 5. Remote access via VPN (recommended)

The portal is designed for VPN access:

- **Tailscale**: install on the Pi and your devices; reach the portal at
  `http://<pi-tailscale-ip>:8080` (or use Tailscale Serve for HTTPS).
- **WireGuard**: connect to your VPN, then browse to the Pi's VPN address.

Do **not** forward port 8080 on your router, and never expose SMB ports
139/445 publicly. The portal requires authentication regardless of network.

### Optional: HTTPS via reverse proxy

Caddy example (`/etc/caddy/Caddyfile`):

```
nas.vpn.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

Then set `PINAS_SESSION_COOKIE_SECURE=true` in config.env and restart.

## 6. Enabling Samba administration (optional, off by default)

Only if you want the portal to *change* shares/config/users:

```bash
sudo install -m 0440 deploy/pi-nas-portal.sudoers /etc/sudoers.d/pi-nas-portal
sudo visudo -cf /etc/sudoers.d/pi-nas-portal      # validate
# set in config.env:
#   PINAS_SAMBA_ADMIN_ENABLED=true
sudo systemctl restart pi-nas-portal
```

The sudoers fragment allows only fixed, argument-validated commands
(`testparm`, `smbpasswd`, `pdbedit -L`, `systemctl … smbd`, `useradd`,
`userdel`, `gpasswd`, `groupadd`, and the `pinas-helper` smb.conf writer).
Every mutation is validated with `testparm`, backed up to
`/var/lib/pi-nas-portal/backups/`, and auto-rolled-back on failure.

Without this opt-in, those pages run in read-only inspection mode.

## 7. PAM authentication (optional)

Default auth uses portal-managed accounts (recommended). To let users sign in
with their existing **Linux** accounts instead (read-only against the system —
accounts are never created/modified by login):

```bash
sudo /opt/pi-nas-portal/backend/.venv/bin/pip install python-pam
# config.env:
#   PINAS_AUTH_PROVIDER=pam
#   PINAS_ADMIN_USERS=pi,youradmin        # who gets the admin role
sudo systemctl restart pi-nas-portal
```

Samba passwords are *not* usable for web login directly (Samba exposes no safe
web-auth API); PAM uses the Linux account password. Portal accounts and PAM can
coexist — switch by editing config.env.

## 8. Upgrades

```bash
cd pi-nas-portal && git pull
sudo ./scripts/install.sh --port 8080 --skip-build   # or rebuild frontend
sudo systemctl restart pi-nas-portal
```

Your accounts, favorites, audit log and cached sizes live in
`/var/lib/pi-nas-portal/pinas.db` and survive upgrades. Upgrades never touch
Samba or your data.

### Backup & recovery

- Portal state: back up `/var/lib/pi-nas-portal/` and `/etc/pi-nas-portal/`.
- smb.conf changes made via the portal: automatic backups in
  `/var/lib/pi-nas-portal/backups/` (roll back from the UI) plus
  `/etc/samba/smb.conf.pinas-bak-*` when written via the helper.
- Your NAS data: unchanged by the portal; keep your usual backup strategy.

## 9. Uninstall

```bash
sudo ./scripts/uninstall.sh                  # keeps portal data + service account
sudo ./scripts/uninstall.sh --purge-data     # also remove portal DB/config
sudo ./scripts/uninstall.sh --purge-account  # also remove the pinas account
```

Uninstalling never deletes NAS data, never alters smb.conf, never stops Samba.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Address already in use` on start | Pick another `PINAS_PORT`; the conflicting service is left alone |
| Files not visible / permission denied | Add `pinas` to the group owning your storage, restart portal |
| Samba pages show "unavailable" | Portal can't read `/etc/samba/smb.conf` — `sudo chmod o+r /etc/samba/smb.conf` or add `pinas` to an appropriate group |
| Admin buttons disabled | `PINAS_SAMBA_ADMIN_ENABLED` is false (default). See section 6 |
| No video thumbnails | `sudo apt install ffmpeg` |
| No service status/connections | Needs systemd + `smbstatus`; fine to ignore on non-systemd systems |
