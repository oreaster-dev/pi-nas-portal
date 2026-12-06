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


def test_personal_section_follows_samba_rights_for_everyone(env):
    """Personal section (roots/files/photos) reflects real share rights for ALL
    users, including admins. Admin management endpoints stay unrestricted."""
    # admin
    r = env.client.post("/api/auth/setup",
                        json={"username": "admin", "password": "AdminPass1!"})
    assert r.status_code == 200
    acsrf = r.json()["csrf_token"]
    r = env.client.post("/api/admin/users",
                        json={"username": "me", "password": "MePass123!"},
                        headers={"X-CSRF-Token": acsrf})
    assert r.status_code == 200, r.text

    # Even the admin only sees 'shared' in the personal roots list, because
    # 'hers' has valid users = hername (not admin). Admin areas stay open.
    r = env.client.get("/api/files/roots")
    names = {x["name"] for x in r.json()["roots"]}
    assert "shared" in names and "hers" not in names  # personal section filtered
    r = env.client.get("/api/files/list?root=hers")
    assert r.status_code == 403  # admin blocked in personal section too
    # ...but admin management is unaffected:
    r = env.client.get("/api/samba/shares")
    assert r.status_code == 200
    assert any(s["name"] == "hers" for s in r.json()["shares"])  # admin sees the share def

    # normal user 'me' also sees only 'shared'
    r = env.client.post("/api/auth/login",
                        json={"username": "me", "password": "MePass123!"})
    assert r.status_code == 200
    r = env.client.get("/api/files/roots")
    names = {x["name"] for x in r.json()["roots"]}
    assert "shared" in names
    assert "hers" not in names
    r = env.client.get("/api/files/download?root=hers&path=secret.txt")
    assert r.status_code == 403
    r = env.client.get("/api/files/list?root=shared")
    assert r.status_code == 200


def test_admin_all_roots_and_share_management(env):
    """Admins: personal roots filtered, but ?all=1 and admin endpoints get everything."""
    r = env.client.post("/api/auth/setup",
                        json={"username": "admin", "password": "AdminPass1!"})
    assert r.status_code == 200
    # personal roots: filtered (admin not in 'hers' valid users)
    r = env.client.get("/api/files/roots")
    names = {x["name"] for x in r.json()["roots"]}
    assert "hers" not in names and "shared" in names
    # admin management: full list
    r = env.client.get("/api/files/roots?all=1")
    names = {x["name"] for x in r.json()["roots"]}
    assert {"shared", "hers"} <= names
    # admin sees all share definitions + permissions
    r = env.client.get("/api/samba/shares")
    assert {s["name"] for s in r.json()["shares"]} >= {"shared", "hers"}
    r = env.client.get("/api/samba/shares/hers/access")
    assert r.status_code == 200
    # admin can scan any root (storage section bypass)
    r = env.client.post("/api/storage/scan/start",
                        json={"root": "hers", "path": "", "depth": 1},
                        headers={"X-CSRF-Token": env.client.cookies.get("pinas_session") and _csrf(env)})
    assert r.status_code == 200, r.text


def _csrf(env) -> str:
    return env.client.get("/api/auth/me").json()["csrf_token"]


def test_nonadmin_shares_and_storage_filtered(env):
    r = env.client.post("/api/auth/setup",
                        json={"username": "admin", "password": "AdminPass1!"})
    acsrf = r.json()["csrf_token"]
    env.client.post("/api/admin/users",
                    json={"username": "me", "password": "MePass123!"},
                    headers={"X-CSRF-Token": acsrf})
    r = env.client.post("/api/auth/login",
                        json={"username": "me", "password": "MePass123!"})
    assert r.status_code == 200
    # non-admin: shares list filtered
    r = env.client.get("/api/samba/shares")
    names = {s["name"] for s in r.json()["shares"]}
    assert "hers" not in names and "shared" in names
    # non-admin: storage scan of others' share blocked
    r = env.client.post("/api/storage/scan/start",
                        json={"root": "hers", "path": "", "depth": 1},
                        headers={"X-CSRF-Token": _csrf(env)})
    assert r.status_code == 403
    # ?all=1 ignored for non-admin
    r = env.client.get("/api/files/roots?all=1")
    names = {x["name"] for x in r.json()["roots"]}
    assert "hers" not in names


def test_media_search_higher_cap(env):
    """Media browsing (kinds filter) isn't limited to 200 results."""
    setup = env.client.post("/api/auth/setup",
                            json={"username": "admin", "password": "AdminPass1!"})
    assert setup.status_code == 200
    # create 250 tiny "images" under shared/Photos
    photos = env.storage / "shared" / "Photos"
    photos.mkdir(exist_ok=True)
    for i in range(250):
        (photos / f"p{i:03}.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    r = env.client.get("/api/files/search?root=shared&path=Photos&kinds=image,video")
    assert r.status_code == 200
    assert len(r.json()["entries"]) == 250  # beyond the old 200 cap
    # explicit limit param respected
    r = env.client.get("/api/files/search?root=shared&path=Photos&kinds=image&limit=50")
    assert len(r.json()["entries"]) == 50
    assert r.json()["truncated"] is True
