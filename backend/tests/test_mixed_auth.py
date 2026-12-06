"""Robust auth: portal accounts always work; Linux users sign in via PAM."""
import sys
import types

from conftest import ADMIN_PASSWORD, USER_PASSWORD, create_regular_user, hdr, login, setup_admin


class FakePam:
    def authenticate(self, username: str, password: str) -> bool:
        return username == "linuxuser" and password == "LinuxPw1"


def test_portal_account_works_even_in_pam_mode(env, monkeypatch):
    """An admin created as an 'app' account must still log in when the provider
    is switched to PAM (no lockout)."""
    csrf = setup_admin(env)  # app-mode admin
    create_regular_user(env, csrf, "alice")
    # switch to PAM
    monkeypatch.setenv("PINAS_AUTH_PROVIDER", "pam")
    mod = types.ModuleType("pam"); mod.pam = FakePam
    monkeypatch.setitem(sys.modules, "pam", mod)
    from app.config import get_settings
    from app import deps
    get_settings.cache_clear()
    deps.get_auth.cache_clear()

    # app-mode admin still logs in with their portal password
    env.client.post("/api/auth/logout")
    r = env.client.post("/api/auth/login",
                        json={"username": "admin", "password": ADMIN_PASSWORD})
    assert r.status_code == 200, r.text
    assert r.json()["user"]["username"] == "admin"


def test_new_linux_user_can_login_via_pam(env, monkeypatch):
    """A Linux account with no portal record can sign in via PAM and gets a
    portal account auto-created (no admin action needed)."""
    monkeypatch.setenv("PINAS_AUTH_PROVIDER", "pam")
    mod = types.ModuleType("pam"); mod.pam = FakePam
    monkeypatch.setitem(sys.modules, "pam", mod)
    from app.config import get_settings
    from app import deps
    get_settings.cache_clear()
    deps.get_auth.cache_clear()

    r = env.client.post("/api/auth/login",
                        json={"username": "linuxuser", "password": "LinuxPw1"})
    assert r.status_code == 200, r.text
    assert r.json()["user"]["username"] == "linuxuser"
    # wrong Linux password rejected
    r = env.client.post("/api/auth/login",
                        json={"username": "linuxuser", "password": "wrong"})
    assert r.status_code == 401
