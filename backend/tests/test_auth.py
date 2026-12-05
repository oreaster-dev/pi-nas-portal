"""Authentication, session, RBAC and CSRF tests."""
from conftest import (ADMIN_PASSWORD, USER_PASSWORD, create_regular_user, hdr, login,
                      setup_admin)


def test_first_run_setup_and_me(env):
    r = env.client.get("/api/auth/me")
    assert r.status_code == 200 and r.json()["setup_required"] is True
    csrf = setup_admin(env)
    r = env.client.get("/api/auth/me")
    assert r.status_code == 200
    body = r.json()
    assert body["user"]["username"] == "admin"
    assert body["user"]["is_admin"] is True
    assert body["csrf_token"] == csrf
    assert body["samba_admin_enabled"] is False
    # Setup only works once.
    r = env.client.post("/api/auth/setup", json={
        "username": "second", "password": "An0therSecret!"})
    assert r.status_code == 403


def test_login_failures(env):
    setup_admin(env)
    env.client.post("/api/auth/logout", headers={})
    r = env.client.post("/api/auth/login",
                        json={"username": "admin", "password": "wrong-password"})
    assert r.status_code == 401
    r = env.client.post("/api/auth/login",
                        json={"username": "ghost", "password": "whatever-123"})
    assert r.status_code == 401


def test_logout_invalidates_session(env):
    csrf = setup_admin(env)
    r = env.client.post("/api/auth/logout", headers=hdr(csrf))
    assert r.status_code == 200
    r = env.client.get("/api/auth/me")
    assert r.status_code == 403


def test_rbac_regular_user_denied_admin(env):
    csrf = setup_admin(env)
    create_regular_user(env, csrf)
    env.client.post("/api/auth/logout", headers=hdr(csrf))
    user_csrf = login(env, "alice", USER_PASSWORD)
    assert env.client.get("/api/admin/users").status_code == 403
    assert env.client.get("/api/samba/config").status_code == 403
    assert env.client.get("/api/samba/users").status_code == 403
    r = env.client.post("/api/samba/service", json={"action": "reload"},
                        headers=hdr(user_csrf))
    assert r.status_code == 403
    # ...but ordinary file access works.
    assert env.client.get("/api/files/list?root=nas").status_code == 200


def test_csrf_required_for_mutations(env):
    setup_admin(env)
    r = env.client.post("/api/files/mkdir", json={"root": "nas", "path": "", "name": "x"})
    assert r.status_code == 403 and r.json()["code"] == "csrf"


def test_password_change_flow(env):
    csrf = setup_admin(env)
    r = env.client.post("/api/auth/password",
                        json={"current_password": ADMIN_PASSWORD,
                              "new_password": "N3wPassword!!"},
                        headers=hdr(csrf))
    assert r.status_code == 200
    r = env.client.get("/api/auth/me")
    assert r.status_code == 403  # old sessions invalidated
    login(env, "admin", "N3wPassword!!")


def test_weak_password_rejected(env):
    r = env.client.post("/api/auth/setup",
                        json={"username": "admin", "password": "short"})
    assert r.status_code in (400, 422)  # rejected by strength rules or schema


def test_login_rate_limit(env, monkeypatch):
    monkeypatch.setenv("PINAS_LOGIN_RATE_LIMIT", "3")
    from app.config import get_settings
    from app import deps

    get_settings.cache_clear()
    setup_admin(env)
    env.client.post("/api/auth/logout")
    for _ in range(3):
        env.client.post("/api/auth/login",
                        json={"username": "admin", "password": "bad"})
    r = env.client.post("/api/auth/login",
                        json={"username": "admin", "password": "bad"})
    assert r.status_code == 413
