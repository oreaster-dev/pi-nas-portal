"""Filesystem permission inspection and guarded changes."""
from __future__ import annotations

from fastapi import APIRouter, Request
from pydantic import BaseModel

from .. import deps
from ..models import PermissionSet

router = APIRouter(prefix="/api/permissions", tags=["permissions"])


@router.get("")
def inspect(request: Request, root: str, path: str = ""):
    deps.require_admin(request)
    return deps.get_perms().inspect(root, path)


@router.post("/set")
def set_permissions(body: PermissionSet, request: Request):
    user = deps.require_admin(request)
    return deps.get_perms().set_permissions(
        body.root, body.path, owner=body.owner, group=body.group, mode=body.mode,
        recursive=body.recursive, confirm=body.confirm,
        actor=user["username"], ip=deps.client_ip(request))


class AclSet(BaseModel):
    root: str
    path: str
    entry: str
    remove: bool = False


@router.post("/acl")
def set_acl(body: AclSet, request: Request):
    user = deps.require_admin(request)
    return deps.get_perms().set_acl(body.root, body.path, body.entry, body.remove,
                                    actor=user["username"], ip=deps.client_ip(request))
