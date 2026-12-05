# Pi NAS Portal

A beautiful, lightweight **private cloud and Samba management portal** for a
Raspberry Pi NAS — think *Synology DSM meets Nextcloud meets Windows Explorer*,
running entirely on your own hardware.

The portal wraps your **existing** Samba server and storage with a modern web
interface you reach from anywhere over your private VPN (WireGuard, Tailscale…).
Your browser talks only to the portal; the portal talks to the filesystem.
Samba keeps running exactly as before — the portal never binds SMB ports and
never modifies your Samba setup unless you explicitly opt in.

## Highlights

**Files & media**
- Full file browser: grid/list views, breadcrumbs, sort, search, multi-select,
  context menus, drag-and-drop **resumable uploads**, streaming downloads,
  folder downloads as ZIP, copy/move/rename/delete, file properties
- Media previews: image gallery, video player, audio player, PDF viewer,
  Markdown rendering, text/code viewer — with on-demand thumbnail caching
- Photos & Videos view, Favorites, Recent Files
- HTTP Range support for video seeking and large downloads

**Storage insight**
- Disk/partition/mount overview with usage bars
- Storage Analyzer: on-demand, cancellable background scans with progress,
  per-folder sizes at every level, stale-data indicators
- Largest Files / Largest Folders reports

**Administration (opt-in, disabled by default)**
- Samba share management with a guided wizard (path picker, access rules,
  masks, extra directives preserved verbatim)
- Samba users (create/delete/enable/disable/passwords), Linux users & groups
- smb.conf structured + raw editor: `testparm` validation, timestamped
  backups, atomic apply, automatic rollback on failure
- Service control (reload/restart/start/stop with confirmations)
- Live connections (sessions/shares/locks via smbstatus), Samba logs,
  failed-auth surfacing, full audit log
- Visual POSIX permission editor with ACL support and guarded recursion

**Platform**
- Dashboard: CPU, memory, temperature, network, uptime, load, Pi model
- Dark & light themes, responsive desktop/mobile layouts
- **Phone-first**: installable as a home-screen web app (PWA manifest), touch-friendly
- Sign in with your **existing Pi / Samba (Linux) account** via PAM — or portal-only accounts
- Starts **automatically on boot** (systemd unit enabled by the installer)
- Everything else runs in the browser — the Pi stays cool

## Architecture

```
┌────────────┐   HTTPS/VPN   ┌──────────────────────────────────────┐
│  Browser    │ ────────────▶ │  FastAPI backend (unprivileged)      │
│  React SPA  │ ◀──────────── │  · auth (scrypt, sessions, CSRF, RBAC)│
└────────────┘   REST + stream│  · file service (path-jail, range IO) │
                              │  · storage scans (background threads) │
                              │  · samba service (read-only by default)│
                              │  · SQLite (app data only)              │
                              └───────┬───────────────────────┬───────┘
                                      │ reads/writes           │ reads (never writes
                              ┌───────▼────────┐               │ unless enabled)
                              │  Your storage  │        ┌──────▼──────┐
                              │  (unchanged)   │        │ Samba/smbd  │
                              └────────────────┘        └─────────────┘
```

- **Backend**: Python, FastAPI, Pydantic, Uvicorn — `backend/app/`
- **Frontend**: React 18, TypeScript, Vite, Tailwind CSS, lucide icons —
  `frontend/src/`, built to `frontend/dist/` and served by the backend
- **Database**: SQLite (accounts, sessions, audit log, favorites, cached
  folder sizes) — it never duplicates your filesystem or Samba's databases
- **No** Docker, Redis, Elasticsearch, or background workers required

## Non-invasive by design

The default installation **cannot** modify Samba:

| Guard | Behavior |
|---|---|
| `PINAS_SAMBA_ADMIN_ENABLED=false` (default) | Every Samba/system mutation endpoint returns `403 admin_disabled` |
| Read-only inspection | Shares and config are *read* from smb.conf to power the UI |
| Independent lifecycle | Separate systemd unit; Samba is never a dependency |
| Atomic config changes | backup → `testparm` → atomic replace → reload → verify → auto-rollback |
| Least privilege | Runs as the `pinas` account; privileged writes go through a tiny allowlisted helper + sudoers fragment |
| Uninstall cleanly | `scripts/uninstall.sh` removes only portal files |

## Quick start (Raspberry Pi)

One command — an interactive wizard walks you through it and finishes with the
portal installed, running, and set to start on every boot:

```bash
curl -fsSL https://raw.githubusercontent.com/oreaster-dev/pi-nas-portal/main/install.sh | sudo bash
```

**If the repo is private** (the default), anonymous `curl` gets a 404. Either
make the repo public on GitHub, or download with your GitHub login first:

```bash
# Option A — clone (uses your git/gh credentials), then run locally:
git clone https://github.com/oreaster-dev/pi-nas-portal.git
cd pi-nas-portal && sudo bash install.sh

# Option B — authenticated download of just the installer:
curl -fsSL -H "Authorization: Bearer $(gh auth token)" \
  https://raw.githubusercontent.com/oreaster-dev/pi-nas-portal/main/install.sh -o install.sh
sudo bash install.sh
```

The installer fetches the rest of the app automatically (works for private
repos too when `gh auth` is available).

The wizard asks for your **storage path**, your **web port**, and how you want
to **sign in**. Choose *"my existing Pi account"* to log in with the same
username & password you use for the Pi and your Samba shares (PAM — nothing is
created or modified on the system).

Then open `http://<pi>:8080` on your phone and **Add to Home Screen** for an
app-like experience. Full guide: **[docs/INSTALL.md](docs/INSTALL.md)**.

## Development

```bash
# backend (http://127.0.0.1:8080)
cd backend && python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
PINAS_STORAGE_ROOTS='[{"name":"nas","path":"/path/to/test-data"}]' \
  .venv/bin/python run.py

# frontend (http://127.0.0.1:5173, proxies /api to 8080)
cd frontend && npm install && npm run dev

# tests
cd backend && .venv/bin/python -m pytest tests/ -q
```

## API

Interactive OpenAPI docs: `/api/docs` on a running instance. All mutating
endpoints require the session's CSRF token (`X-CSRF-Token` header) in addition
to the session cookie.

## Security model

- scrypt password hashing, HttpOnly+SameSite session cookies, sliding expiry
- Login rate limiting + audit logging of every sensitive action
- CSRF middleware on all mutations; strict security headers
- Canonical-path jailing: every file path is resolved against configured
  storage roots; symlink escapes are refused
- No shell execution anywhere — subprocesses are fixed argument lists
- Subprocess tools (`smbpasswd`, `systemctl`, …) run via `sudo -n` with the
  narrow sudoers fragment in `deploy/` when admin mode is enabled

## License

Private project — all rights reserved by the repository owner.
