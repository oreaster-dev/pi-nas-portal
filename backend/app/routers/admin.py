"""Administration: application accounts, Linux users/groups (guarded)."""
from __future__ import annotations

from fastapi import APIRouter, Request
from pydantic import BaseModel

from .. import deps
from ..models import AdminUserCreate, AdminUserUpdate

router = APIRouter(prefix="/api/admin", tags=["admin"])


# ------------------------------------------------------------------ app accounts
@router.get("/users")
def list_app_users(request: Request):
    deps.require_admin(request)
    return {"users": deps.get_auth().list_users()}


@router.post("/users")
def create_app_user(body: AdminUserCreate, request: Request):
    user = deps.require_admin(request)
    created = deps.get_auth().create_user(body.username, body.password,
                                          body.display_name, body.is_admin)
    deps.get_audit().log(user["username"], "app.user.create", body.username,
                         deps.client_ip(request))
    return {"user": {k: created[k] for k in ("username", "display_name", "is_admin",
                                             "auth_source")}}


@router.patch("/users/{username}")
def update_app_user(username: str, body: AdminUserUpdate, request: Request):
    user = deps.require_admin(request)
    updated = deps.get_auth().update_user(
        username, display_name=body.display_name, is_admin=body.is_admin,
        disabled=body.disabled, password=body.password)
    deps.get_audit().log(user["username"], "app.user.update", username,
                         deps.client_ip(request))
    return {"user": {k: updated[k] for k in ("username", "display_name", "is_admin",
                                             "auth_source")}}


@router.delete("/users/{username}")
def delete_app_user(username: str, request: Request, confirm: bool = False):
    from ..errors import bad_request

    user = deps.require_admin(request)
    if not confirm:
        raise bad_request("User deletion requires confirm=true", "confirm_required")
    deps.get_auth().delete_user(username, user["username"])
    deps.get_audit().log(user["username"], "app.user.delete", username,
                         deps.client_ip(request))
    return {"message": f"User '{username}' deleted"}


@router.get("/audit")
def audit_log(request: Request, limit: int = 100, offset: int = 0):
    deps.require_admin(request)
    return {"entries": deps.get_audit().list(limit=limit, offset=offset)}


# ------------------------------------------------------------------ linux accounts
@router.get("/linux-users")
def linux_users(request: Request):
    deps.require_admin(request)
    return {"users": deps.get_linux_users().list_users(),
            "admin_enabled": deps.get_settings().samba_admin_enabled}


@router.get("/linux-groups")
def linux_groups(request: Request):
    deps.require_admin(request)
    return {"groups": deps.get_linux_users().list_groups()}


class LinuxUserCreate(BaseModel):
    username: str


@router.post("/linux-users")
def linux_user_create(body: LinuxUserCreate, request: Request):
    user = deps.require_admin(request)
    return deps.get_linux_users().create_user(body.username, user["username"],
                                              deps.client_ip(request))


class LinuxUserDelete(BaseModel):
    remove_home: bool = False
    confirm: bool = False


@router.delete("/linux-users/{username}")
def linux_user_delete(username: str, request: Request, remove_home: bool = False,
                      confirm: bool = False):
    from ..errors import bad_request

    user = deps.require_admin(request)
    if not confirm:
        raise bad_request("Account deletion requires confirm=true", "confirm_required")
    return deps.get_linux_users().delete_user(username, remove_home,
                                              user["username"], deps.client_ip(request))


class GroupMembership(BaseModel):
    username: str
    group: str
    member: bool


@router.post("/linux-groups/membership")
def group_membership(body: GroupMembership, request: Request):
    user = deps.require_admin(request)
    return deps.get_linux_users().set_group_membership(
        body.username, body.group, body.member, user["username"], deps.client_ip(request))


class GroupCreate(BaseModel):
    name: str


@router.post("/linux-groups")
def group_create(body: GroupCreate, request: Request):
    user = deps.require_admin(request)
    return deps.get_linux_users().create_group(body.name, user["username"],
                                               deps.client_ip(request))
