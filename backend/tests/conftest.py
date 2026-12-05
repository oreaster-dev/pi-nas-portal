"""Shared fixtures: an isolated app instance backed by a temp storage tree."""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

ADMIN_PASSWORD = "Sup3rSecret!"
USER_PASSWORD = "Us3rPassword!"


def _clear_caches() -> None:
    from app.config import get_settings
    from app import deps
    from app.services import roots as roots_mod

    get_settings.cache_clear()
    for f in (deps.get_db, deps.get_audit, deps.get_auth, deps.get_files,
              deps.get_storage, deps.get_samba, deps.get_thumbs, deps.get_perms,
              deps.get_linux_users):
        f.cache_clear()
    roots_mod.invalidate()


@pytest.fixture()
def env(tmp_path, monkeypatch):
    storage = tmp_path / "storage"
    (storage / "docs").mkdir(parents=True)
    (storage / "docs" / "hello.txt").write_text("hello world")
    (storage / "docs" / "data.csv").write_text("a,b\n1,2\n")
    (storage / "photos").mkdir()
    (storage / "photos" / "note.md").write_text("# Title\n\nsome text\n")
    (storage / ".hidden").mkdir()
    big = storage / "big.bin"
    big.write_bytes(b"\x00" * 4096)

    smb = tmp_path / "smb.conf"
    smb.write_text(
        "[global]\n   workgroup = WORKGROUP\n   server string = Test NAS\n"
        "   security = user\n\n"
        "[media]\n   path = {p}\n   read only = no\n   valid users = @media\n"
        "   custom directive = keepme\n".format(p=storage / "media")
    )

    monkeypatch.setenv("PINAS_STORAGE_ROOTS",
                       json.dumps([{"name": "nas", "path": str(storage)}]))
    monkeypatch.setenv("PINAS_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("PINAS_INCLUDE_SAMBA_SHARES", "false")
    monkeypatch.setenv("PINAS_SAMBA_CONF_PATH", str(smb))
    monkeypatch.setenv("PINAS_AUTH_PROVIDER", "app")
    monkeypatch.setenv("PINAS_ENVIRONMENT", "test")
    monkeypatch.setenv("PINAS_LOGIN_RATE_LIMIT", "100")

    _clear_caches()
    from app.main import create_app
    from fastapi.testclient import TestClient

    client = TestClient(create_app())
    return SimpleNamespace(client=client, storage=storage, smb_conf=smb, tmp=tmp_path)


def setup_admin(env) -> str:
    r = env.client.post("/api/auth/setup", json={
        "username": "admin", "password": ADMIN_PASSWORD, "display_name": "Admin"})
    assert r.status_code == 200, r.text
    return r.json()["csrf_token"]


def login(env, username: str, password: str) -> str:
    r = env.client.post("/api/auth/login",
                        json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return r.json()["csrf_token"]


def hdr(csrf: str) -> dict:
    return {"X-CSRF-Token": csrf}


def create_regular_user(env, csrf: str, username: str = "alice") -> None:
    r = env.client.post("/api/admin/users",
                        json={"username": username, "password": USER_PASSWORD},
                        headers=hdr(csrf))
    assert r.status_code == 200, r.text


def wait_scan(env, scan_id: str, timeout: float = 15.0) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        r = env.client.get(f"/api/storage/scan/{scan_id}")
        assert r.status_code == 200, r.text
        body = r.json()
        if body["status"] != "running":
            return body
        time.sleep(0.05)
    raise AssertionError("scan did not finish in time")
