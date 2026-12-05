"""Filesystem permission inspection and guarded modification."""
import os
import stat

from conftest import hdr, setup_admin


def test_inspect_permissions(env):
    csrf = setup_admin(env)
    r = env.client.get("/api/permissions?root=nas&path=docs/hello.txt")
    assert r.status_code == 200
    body = r.json()
    assert body["owner"] and body["group"]
    assert len(body["mode"]) == 4
    assert body["filemode"][0] == "-"


def test_set_mode(env):
    csrf = setup_admin(env)
    r = env.client.post("/api/permissions/set",
                        json={"root": "nas", "path": "docs/hello.txt", "mode": "0600"},
                        headers=hdr(csrf))
    assert r.status_code == 200, r.text
    mode = stat.S_IMODE(os.stat(env.storage / "docs" / "hello.txt").st_mode)
    assert mode == 0o600


def test_recursive_requires_confirmation(env):
    csrf = setup_admin(env)
    r = env.client.post("/api/permissions/set",
                        json={"root": "nas", "path": "docs", "mode": "0700",
                              "recursive": True},
                        headers=hdr(csrf))
    assert r.status_code == 400 and r.json()["code"] == "confirm_required"
    r = env.client.post("/api/permissions/set",
                        json={"root": "nas", "path": "docs", "mode": "0700",
                              "recursive": True, "confirm": True},
                        headers=hdr(csrf))
    assert r.status_code == 200
    assert r.json()["changed"] >= 2


def test_invalid_owner_rejected(env):
    csrf = setup_admin(env)
    r = env.client.post("/api/permissions/set",
                        json={"root": "nas", "path": "docs", "owner": "no_such_user_xyz"},
                        headers=hdr(csrf))
    assert r.status_code == 400


def test_regular_user_cannot_change_permissions(env):
    from conftest import USER_PASSWORD, create_regular_user, login

    csrf = setup_admin(env)
    create_regular_user(env, csrf)
    env.client.post("/api/auth/logout", headers=hdr(csrf))
    user_csrf = login(env, "alice", USER_PASSWORD)
    r = env.client.get("/api/permissions?root=nas&path=docs")
    assert r.status_code == 403
    r = env.client.post("/api/permissions/set",
                        json={"root": "nas", "path": "docs", "mode": "0777"},
                        headers=hdr(user_csrf))
    assert r.status_code == 403
