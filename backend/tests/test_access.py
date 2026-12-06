"""Per-user share/file access control (Samba valid users as the decider)."""
import json
import sys
import types
from pathlib import Path

import pytest


def _clear():
    from app.config import get_settings
    from app import deps
    from app.services import roots as roots_mod
    from app.services.access_service import _user_groups

    get_settings.cache_clear()
    for f in (deps.get_db, deps.get_audit, deps.get_auth, deps.get_files,
              deps.get_storage, deps.get_samba, deps.get_thumbs, deps.get_perms,
              deps.get_linux_users, deps.get_access):
        f.cache_clear()
    roots_mod.invalidate()
    _user_groups.cache_clear()


@pytest.fixture()
def env(tmp_path, monkeypatch):
    storage = tmp_path / "storage"
    (storage / "shared").mkdir(parents=True)
    (storage / "shared" / "public.txt").write_text("everyone")
    hers = tmp_path / "hers"
    hers.mkdir()
    (hers / "secret.txt").write_text("private")
    smb = tmp_path / "smb.conf"
    smb.write_text(
        "[global]\n   workgroup = WG\n\n"
        f"[shared]\n   path = {storage / 'shared'}\n\n"
        f"[hers]\n   path = {hers}\n   valid users = hername\n"
    )
    monkeypatch.setenv("PINAS_STORAGE_ROOTS", json.dumps(
        [{"name": "shared", "path": str(storage / "shared")},
         {"name": "hers", "path": str(hers)}]))
    monkeypatch.setenv("PINAS_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("PINAS_INCLUDE_SAMBA_SHARES", "true")
    monkeypatch.setenv("PINAS_SAMBA_CONF_PATH", str(smb))
    monkeypatch.setenv("PINAS_AUTH_PROVIDER", "app")
    monkeypatch.setenv("PINAS_LOGIN_RATE_LIMIT", "100")
    _clear()
    from app.main import create_app
    from fastapi.testclient import TestClient

    class E: pass
    e = E()
    e.client = TestClient(create_app())
    e.storage = storage
    e.hers = hers
    return e


def _setup(client, u, p, admin=False):
    if admin:
        r = client.post("/api/auth/setup", json={"username": u, "password": p})
    else:
        r = client.post("/api/auth/login", json={"username": u, "password": p})
    assert r.status_code == 200, r.text


def test_admin_sees_all_user_sees_only_allowed(env):
    # admin
    r = env.client.post("/api/auth/setup",
                        json={"username": "admin", "password": "AdminPass1!"})
    assert r.status_code == 200
    acsrf = r.json()["csrf_token"]
    # create regular user 'hername' is not a portal user; make 'me' a normal user
    r = env.client.post("/api/admin/users",
                        json={"username": "me", "password": "MePass123!"},
                        headers={"X-CSRF-Token": acsrf})
    assert r.status_code == 200, r.text

    # admin sees both roots
    r = env.client.get("/api/files/roots")
    names = {x["name"] for x in r.json()["roots"]}
    assert {"shared", "hers"} <= names

    # normal user 'me' (not in 'hers' valid users, not in group) sees only 'shared'
    r = env.client.post("/api/auth/login",
                        json={"username": "me", "password": "MePass123!"})
    assert r.status_code == 200
    r = env.client.get("/api/files/roots")
    names = {x["name"] for x in r.json()["roots"]}
    assert "shared" in names
    assert "hers" not in names

    # and is blocked from browsing it directly
    r = env.client.get("/api/files/list?root=hers")
    assert r.status_code == 403
    r = env.client.get("/api/files/download?root=hers&path=secret.txt")
    assert r.status_code == 403
    # but can browse the shared one
    r = env.client.get("/api/files/list?root=shared")
    assert r.status_code == 200
