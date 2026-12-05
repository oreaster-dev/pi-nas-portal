"""First-boot setup via an existing system account (PAM mode)."""
import sys
import types

from conftest import setup_admin  # noqa: F401


class FakePam:
    """Stand-in for python-pam: accepts pi/raspberry, rejects the rest."""

    def authenticate(self, username: str, password: str) -> bool:
        return username == "pi" and password == "raspberry"


def _install_fake_pam(monkeypatch):
    mod = types.ModuleType("pam")
    mod.pam = FakePam
    monkeypatch.setitem(sys.modules, "pam", mod)


def _pam_env(env, monkeypatch):
    monkeypatch.setenv("PINAS_AUTH_PROVIDER", "pam")
    from app.config import get_settings
    from app import deps

    get_settings.cache_clear()
    for f in (deps.get_auth,):
        f.cache_clear()


def test_pam_setup_registers_existing_account_as_admin(env, monkeypatch):
    _install_fake_pam(monkeypatch)
    _pam_env(env, monkeypatch)

    r = env.client.get("/api/auth/me")
    assert r.json()["setup_required"] is True
    assert r.json()["pam_available"] is True

    # Wrong system password is rejected and creates nothing.
    r = env.client.post("/api/auth/setup/pam",
                        json={"username": "pi", "password": "wrong"})
    assert r.status_code == 401
    r = env.client.get("/api/auth/me")
    assert r.json()["setup_required"] is True

    # Correct credentials bootstrap the admin.
    r = env.client.post("/api/auth/setup/pam",
                        json={"username": "pi", "password": "raspberry"})
    assert r.status_code == 200, r.text
    assert r.json()["user"]["username"] == "pi"
    assert r.json()["user"]["is_admin"] is True

    # Setup is complete; a second bootstrap is refused.
    r = env.client.post("/api/auth/setup/pam",
                        json={"username": "pi", "password": "raspberry"})
    assert r.status_code == 403

    # Login keeps working with the same system password.
    r = env.client.post("/api/auth/login",
                        json={"username": "pi", "password": "raspberry"})
    assert r.status_code == 200
    r = env.client.post("/api/auth/login",
                        json={"username": "pi", "password": "nope"})
    assert r.status_code == 401


def test_pam_setup_rejected_in_app_mode(env):
    setup_admin(env)  # app provider by default in fixtures
    r = env.client.post("/api/auth/setup/pam",
                        json={"username": "pi", "password": "raspberry"})
    assert r.status_code == 403  # setup already complete
