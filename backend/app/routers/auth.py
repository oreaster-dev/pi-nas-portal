"""Authentication endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Request, Response

from .. import deps
from ..config import get_settings
from ..errors import ApiError, bad_request, forbidden, too_large
from ..models import (LoginRequest, MeResponse, MessageResponse, PasswordChange,
                      SetupRequest, UserOut)
from ..security import RateLimiter

router = APIRouter(prefix="/api/auth", tags=["auth"])
_limiter = RateLimiter()


@router.post("/login")
def login(body: LoginRequest, request: Request, response: Response):
    settings = get_settings()
    auth = deps.get_auth()
    audit = deps.get_audit()
    ip = deps.client_ip(request)
    key = f"{ip}|{body.username.lower()}"
    if not _limiter.allow(key, settings.login_rate_limit, settings.login_rate_window_sec):
        audit.log(body.username, "auth.login.rate_limited", "", ip)
        wait = _limiter.retry_after(key, settings.login_rate_window_sec)
        raise too_large(
            f"Too many login attempts. Please wait about {wait} seconds and try again.",
            "rate_limited")
    try:
        result = auth.login(body.username, body.password, ip,
                            request.headers.get("user-agent", ""))
    except Exception as e:
        audit.log(body.username, "auth.login.failed", "", ip)
        raise e
    audit.log(result["user"]["username"], "auth.login.success", "", ip)
    response.set_cookie(
        settings.session_cookie_name, result["token"],
        max_age=settings.session_ttl_minutes * 60, httponly=True,
        samesite="lax", secure=settings.session_cookie_secure, path="/",
    )
    return {
        "user": result["user"], "csrf_token": result["csrf_token"],
        "samba_admin_enabled": settings.samba_admin_enabled,
        "thumbnails_enabled": settings.thumbnails_enabled,
        "auth_provider": settings.auth_provider,
    }


@router.post("/logout", response_model=MessageResponse)
def logout(request: Request, response: Response):
    settings = get_settings()
    deps.get_auth().logout(deps.session_token(request, settings))
    response.delete_cookie(settings.session_cookie_name, path="/")
    return {"message": "Logged out"}


@router.get("/me", response_model=MeResponse)
def me(request: Request):
    settings = get_settings()
    auth = deps.get_auth()
    user = auth.session_for_token(deps.session_token(request, settings))
    setup_required = auth.setup_required()
    if not user:
        if setup_required:
            return MeResponse(user=UserOut(username=""), csrf_token="",
                              samba_admin_enabled=settings.samba_admin_enabled,
                              thumbnails_enabled=settings.thumbnails_enabled,
                              auth_provider=settings.auth_provider,
                              setup_required=True,
                              pam_available=_pam_available())
        raise forbidden("Not authenticated", "not_authenticated")
    return MeResponse(
        user=UserOut(**{k: user[k] for k in ("username", "display_name", "is_admin",
                                             "auth_source")}),
        csrf_token=user["csrf_token"],
        samba_admin_enabled=settings.samba_admin_enabled,
        thumbnails_enabled=settings.thumbnails_enabled,
        auth_provider=settings.auth_provider,
        setup_required=False,
        pam_available=_pam_available(),
    )


def _pam_available() -> bool:
    try:
        import pam  # type: ignore  # noqa: F401
        return True
    except ImportError:
        return False


@router.post("/password", response_model=MessageResponse)
def change_password(body: PasswordChange, request: Request):
    user = deps.current_user(request)
    auth = deps.get_auth()
    auth.change_password(user["username"], body.current_password, body.new_password)
    deps.get_audit().log(user["username"], "auth.password.change", "", deps.client_ip(request))
    return {"message": "Password updated. Please log in again."}


@router.post("/setup")
def first_run_setup(body: SetupRequest, request: Request, response: Response):
    """Creates the initial administrator. Only works when no accounts exist."""
    settings = get_settings()
    auth = deps.get_auth()
    if not auth.setup_required():
        raise forbidden("Setup already completed", "setup_complete")
    auth.create_user(body.username, body.password, body.display_name, is_admin=True)
    deps.get_audit().log(body.username, "auth.setup", "initial administrator created",
                         deps.client_ip(request))
    result = auth.login(body.username, body.password, deps.client_ip(request),
                        request.headers.get("user-agent", ""))
    response.set_cookie(
        settings.session_cookie_name, result["token"],
        max_age=settings.session_ttl_minutes * 60, httponly=True,
        samesite="lax", secure=settings.session_cookie_secure, path="/",
    )
    return {"user": result["user"], "csrf_token": result["csrf_token"]}


class PamSetupRequest(LoginRequest):
    pass


@router.post("/setup/pam")
def first_run_setup_pam(body: PamSetupRequest, request: Request, response: Response):
    """Bootstrap using an EXISTING Linux/Samba account (PAM mode).

    Works once, only when no portal accounts exist yet: verifies the given
    credentials against PAM (the same password used by Linux/Samba), then
    registers that account as the portal administrator. Nothing on the
    system is created or modified.
    """
    settings = get_settings()
    auth = deps.get_auth()
    audit = deps.get_audit()
    ip = deps.client_ip(request)
    if not auth.setup_required():
        raise forbidden("Setup already completed", "setup_complete")
    key = f"pamsetup|{ip}"
    if not _limiter.allow(key, settings.login_rate_limit,
                          settings.login_rate_window_sec):
        raise too_large("Too many attempts. Try again later.", "rate_limited")
    if settings.auth_provider != "pam":
        raise bad_request("PAM authentication is not enabled on this server. "
                          "Set PINAS_AUTH_PROVIDER=pam in the portal configuration "
                          "first (the install wizard can do this).", "pam_not_enabled")
    try:
        auth._login_pam(body.username, body.password)  # validates + upserts
    except ApiError:
        audit.log(body.username, "auth.setup_pam.failed", "", ip)
        raise
    # Promote to administrator (first account becomes admin).
    from ..db import now as _now

    deps.get_db().execute(
        "UPDATE users SET is_admin=1, updated_at=? WHERE username=?",
        (_now(), body.username.strip()))
    audit.log(body.username, "auth.setup_pam", "system account registered as admin", ip)
    result = auth.login(body.username, body.password, ip,
                        request.headers.get("user-agent", ""))
    response.set_cookie(
        settings.session_cookie_name, result["token"],
        max_age=settings.session_ttl_minutes * 60, httponly=True,
        samesite="lax", secure=settings.session_cookie_secure, path="/",
    )
    return {"user": result["user"], "csrf_token": result["csrf_token"]}
