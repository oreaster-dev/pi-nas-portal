"""Samba config parsing, guarded mutations, and safety protocol tests."""
from app.services.samba_service import (model_to_section, parse_smb_conf,
                                        replace_section, share_to_model)
from conftest import hdr, setup_admin

SAMPLE = """# comment
[global]
   workgroup = WORKGROUP
   server string = Pi NAS
   security = user
   custom global = keepme

[media]
   path = /srv/nas/media
   read only = no
   valid users = alice @media
   custom directive = preserve-me

[backup]
   path = /srv/nas/backup
"""


def test_parse_sections_and_params():
    p = parse_smb_conf(SAMPLE)
    assert p["order"] == ["global", "media", "backup"]
    assert p["sections"]["global"]["workgroup"] == "WORKGROUP"
    assert p["sections"]["media"]["valid users"] == "alice @media"


def test_share_model_preserves_unknown_directives():
    p = parse_smb_conf(SAMPLE)
    share = share_to_model("media", p["sections"]["media"])
    assert share["read_only"] is False
    assert share["valid_users"] == ["alice", "@media"]
    assert share["extra"]["custom directive"] == "preserve-me"
    rendered = model_to_section("media", share)
    assert "custom directive = preserve-me" in rendered
    assert "read only = no" in rendered


def test_replace_section_keeps_rest_verbatim():
    p = parse_smb_conf(SAMPLE)
    share = share_to_model("media", p["sections"]["media"])
    share["comment"] = "Updated comment"
    new = replace_section(SAMPLE, "media", model_to_section("media", share))
    assert "[global]" in new and "custom global = keepme" in new
    assert "[backup]" in new
    assert "comment = Updated comment" in new
    assert "custom directive = preserve-me" in new


def test_delete_section():
    new = replace_section(SAMPLE, "backup", None)
    assert "[backup]" not in new
    assert "[media]" in new


def test_append_section():
    share = {"name": "photos", "path": "/srv/nas/photos", "read_only": True,
             "browseable": True, "guest_ok": False, "valid_users": [], "write_list": [],
             "max_connections": 0, "create_mask": "0664", "directory_mask": "0775",
             "comment": "", "extra": {}}
    new = replace_section(SAMPLE, "photos", model_to_section("photos", share))
    assert "[photos]" in new


def test_mutations_blocked_when_admin_disabled(env):
    csrf = setup_admin(env)
    r = env.client.post("/api/samba/shares",
                        json={"name": "x", "path": str(env.storage)},
                        headers=hdr(csrf))
    assert r.status_code == 403 and r.json()["code"] == "admin_disabled"
    r = env.client.post("/api/samba/config/apply",
                        json={"content": "[global]\n", "confirm": True},
                        headers=hdr(csrf))
    assert r.status_code == 403
    r = env.client.post("/api/samba/service", json={"action": "reload"},
                        headers=hdr(csrf))
    assert r.status_code == 403
    r = env.client.post("/api/samba/users",
                        json={"username": "bob", "password": "x"}, headers=hdr(csrf))
    assert r.status_code == 403
    # Reads still work.
    r = env.client.get("/api/samba/shares")
    assert r.status_code == 200
    names = {s["name"] for s in r.json()["shares"]}
    assert "media" in names


def _enable_admin(env, monkeypatch):
    monkeypatch.setenv("PINAS_SAMBA_ADMIN_ENABLED", "true")
    from app.config import get_settings
    from app import deps

    get_settings.cache_clear()
    deps.get_samba.cache_clear()


def test_share_crud_with_backups(env, monkeypatch):
    csrf = setup_admin(env)
    _enable_admin(env, monkeypatch)
    target = env.storage / "newshare"
    target.mkdir()

    r = env.client.post("/api/samba/shares",
                        json={"name": "newshare", "path": str(target),
                              "comment": "A new share", "read_only": False},
                        headers=hdr(csrf))
    assert r.status_code == 200, r.text
    content = env.smb_conf.read_text()
    assert "[newshare]" in content and "A new share" in content

    r = env.client.put("/api/samba/shares/newshare",
                       json={"name": "newshare", "path": str(target),
                             "read_only": True, "guest_ok": False},
                       headers=hdr(csrf))
    assert r.status_code == 200, r.text
    content = env.smb_conf.read_text()
    assert "[newshare]" in content
    assert "read only = yes" in content.split("[newshare]")[1]
    # Unrelated sections and custom directives survived (fixture uses "keepme").
    assert "custom directive = keepme" in content
    assert "[media]" in content

    r = env.client.get("/api/samba/config/backups")
    assert len(r.json()["backups"]) >= 2

    r = env.client.delete("/api/samba/shares/newshare", headers=hdr(csrf))
    assert r.status_code == 400  # needs confirm
    r = env.client.delete("/api/samba/shares/newshare?confirm=true", headers=hdr(csrf))
    assert r.status_code == 200
    assert "[newshare]" not in env.smb_conf.read_text()


def test_config_apply_and_rollback(env, monkeypatch):
    csrf = setup_admin(env)
    _enable_admin(env, monkeypatch)
    original = env.smb_conf.read_text()
    new_conf = original + "\n[extra]\n   path = /tmp\n"
    r = env.client.post("/api/samba/config/apply",
                        json={"content": new_conf, "confirm": True},
                        headers=hdr(csrf))
    assert r.status_code == 200, r.text
    assert "[extra]" in env.smb_conf.read_text()

    backups = env.client.get("/api/samba/config/backups").json()["backups"]
    assert backups
    r = env.client.post("/api/samba/config/rollback",
                        json={"name": backups[0]["name"], "confirm": True},
                        headers=hdr(csrf))
    assert r.status_code == 200
    assert "[extra]" not in env.smb_conf.read_text()

    # Invalid config (no global) is rejected before touching the file.
    r = env.client.post("/api/samba/config/apply",
                        json={"content": "[nope]\n", "confirm": True},
                        headers=hdr(csrf))
    assert r.status_code == 400
    assert "[global]" in env.smb_conf.read_text()


def test_validate_endpoint(env):
    csrf = setup_admin(env)
    r = env.client.post("/api/samba/config/validate",
                        json={"content": "[global]\n   workgroup = WG\n"},
                        headers=hdr(csrf))
    assert r.status_code == 200
    assert "ok" in r.json()


def test_status_shape(env):
    setup_admin(env)
    r = env.client.get("/api/samba/status")
    assert r.status_code == 200
    body = r.json()
    assert "smbd" in body and "admin_enabled" in body
    assert body["conf_exists"] is True
