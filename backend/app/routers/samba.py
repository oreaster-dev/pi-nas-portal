"""Samba administration endpoints (mutations are guarded + audited)."""
from __future__ import annotations

from fastapi import APIRouter, Request
from pydantic import BaseModel

from .. import deps
from ..errors import bad_request
from ..models import (ConfigApplyRequest, SambaPasswordChange, SambaUserIn, ServiceAction,
                      ShareIn)

router = APIRouter(prefix="/api/samba", tags=["samba"])


# ------------------------------------------------------------------ status & shares
@router.get("/status")
def status(request: Request):
    deps.current_user(request)
    return deps.get_samba().status()


@router.get("/shares")
def shares(request: Request):
    """Admins see every share (management). Non-admins see only shares their
    account can access (drives the personal 'Shared Folders' page)."""
    user = deps.current_user(request)
    all_shares = deps.get_samba().shares()
    if user["is_admin"]:
        return {"shares": all_shares,
                "admin_enabled": deps.get_settings().samba_admin_enabled}
    access = deps.get_access()
    visible = [s for s in all_shares
               if access.allowed_root(user["username"], False, s["name"], s.get("path", ""))]
    return {"shares": visible,
            "admin_enabled": deps.get_settings().samba_admin_enabled}


@router.get("/shares/{name}")
def share_detail(name: str, request: Request):
    deps.current_user(request)
    return deps.get_samba().get_share(name)


@router.get("/shares/{name}/access")
def share_access(name: str, request: Request):
    """Which portal users can see/browse this share in the personal section."""
    deps.require_admin(request)
    samba = deps.get_samba()
    share = samba.get_share(name)
    valid = share.get("valid_users") or []
    users = deps.get_auth().list_users()
    access = deps.get_access()
    # find the root matching this share (by name)
    path = share.get("path", "")
    rows = []
    for u in users:
        uname = u["username"]
        allowed = access.allowed_root(uname, bool(u["is_admin"]), name, path)
        rows.append({
            "username": uname,
            "is_admin": bool(u["is_admin"]),
            "allowed": allowed,
            "reason": ("admin" if u["is_admin"] else
                       "open to all" if not valid else
                       "in valid users" if allowed else "not in valid users"),
        })
    return {"share": name, "valid_users": valid, "users": rows}


@router.post("/shares")
def share_create(body: ShareIn, request: Request):
    user = deps.require_admin(request)
    return deps.get_samba().create_share(body.model_dump(), user["username"],
                                         deps.client_ip(request))


@router.put("/shares/{name}")
def share_update(name: str, body: ShareIn, request: Request):
    user = deps.require_admin(request)
    return deps.get_samba().update_share(name, body.model_dump(), user["username"],
                                         deps.client_ip(request))


@router.delete("/shares/{name}")
def share_delete(name: str, request: Request, confirm: bool = False):
    user = deps.require_admin(request)
    if not confirm:
        raise bad_request("Share deletion requires confirm=true", "confirm_required")
    return deps.get_samba().delete_share(name, user["username"], deps.client_ip(request))


# ------------------------------------------------------------------ configuration
@router.get("/config")
def config_structured(request: Request):
    deps.require_admin(request)
    samba = deps.get_samba()
    return {"global": samba.global_settings(), "shares": samba.shares(),
            "path": str(deps.get_settings().samba_conf_path),
            "exists": samba.conf_exists(),
            "admin_enabled": deps.get_settings().samba_admin_enabled}


@router.get("/config/raw")
def config_raw(request: Request):
    deps.require_admin(request)
    return {"content": deps.get_samba().read_raw()}


class ValidateRequest(BaseModel):
    content: str


@router.post("/config/validate")
def config_validate(body: ValidateRequest, request: Request):
    deps.require_admin(request)
    return deps.get_samba().validate_text(body.content)


@router.post("/config/apply")
def config_apply(body: ConfigApplyRequest, request: Request):
    user = deps.require_admin(request)
    if not body.confirm:
        raise bad_request("Applying configuration requires confirm=true", "confirm_required")
    return deps.get_samba().apply_config(body.content, user["username"],
                                         deps.client_ip(request))


@router.get("/config/backups")
def config_backups(request: Request):
    deps.require_admin(request)
    return {"backups": deps.get_samba().list_backups()}


class RollbackRequest(BaseModel):
    name: str
    confirm: bool = False


@router.post("/config/rollback")
def config_rollback(body: RollbackRequest, request: Request):
    user = deps.require_admin(request)
    if not body.confirm:
        raise bad_request("Rollback requires confirm=true", "confirm_required")
    return deps.get_samba().rollback(body.name, user["username"], deps.client_ip(request))


# ------------------------------------------------------------------ service control
@router.post("/service")
def service_action(body: ServiceAction, request: Request):
    user = deps.require_admin(request)
    if body.action in ("stop", "restart") and not body.confirm:
        raise bad_request(f"'{body.action}' requires confirm=true", "confirm_required")
    return deps.get_samba().service_action(body.action, user["username"],
                                           deps.client_ip(request))


@router.get("/connections")
def connections(request: Request):
    deps.require_admin(request)
    return deps.get_samba().connections()


# ------------------------------------------------------------------ samba users
@router.get("/users")
def samba_users(request: Request):
    deps.require_admin(request)
    return {"users": deps.get_samba().samba_users(),
            "admin_enabled": deps.get_settings().samba_admin_enabled}


@router.post("/users")
def samba_user_create(body: SambaUserIn, request: Request):
    user = deps.require_admin(request)
    return deps.get_samba().samba_user_create(body.username, body.password,
                                              user["username"], deps.client_ip(request))


@router.delete("/users/{username}")
def samba_user_delete(username: str, request: Request, confirm: bool = False):
    user = deps.require_admin(request)
    if not confirm:
        raise bad_request("User deletion requires confirm=true", "confirm_required")
    return deps.get_samba().samba_user_delete(username, user["username"],
                                              deps.client_ip(request))


class EnabledRequest(BaseModel):
    enabled: bool


@router.post("/users/{username}/enabled")
def samba_user_enabled(username: str, body: EnabledRequest, request: Request):
    user = deps.require_admin(request)
    return deps.get_samba().samba_user_set_enabled(username, body.enabled,
                                                   user["username"], deps.client_ip(request))


@router.post("/users/{username}/password")
def samba_user_password(username: str, body: SambaPasswordChange, request: Request):
    user = deps.require_admin(request)
    return deps.get_samba().samba_user_password(username, body.new_password,
                                                user["username"], deps.client_ip(request))
