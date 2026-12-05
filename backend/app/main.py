"""FastAPI application assembly."""
from __future__ import annotations

import logging
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import __version__, deps
from .config import get_settings
from .errors import ApiError
from .routers import admin, auth, files, permissions, samba, storage, system, terminal

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
logger = logging.getLogger("pinas")

SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
CSRF_EXEMPT = {"/api/auth/login", "/api/auth/setup", "/api/auth/setup/pam"}


def create_app() -> FastAPI:
    settings = get_settings()
    logging.getLogger().setLevel(settings.log_level.upper())

    app = FastAPI(
        title=settings.app_name,
        version=__version__,
        docs_url="/api/docs",
        openapi_url="/api/openapi.json",
    )

    if settings.cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=settings.cors_origins,
            allow_credentials=True,
            allow_methods=["*"],
            allow_headers=["*", "X-CSRF-Token"],
        )

    @app.middleware("http")
    async def security_and_csrf(request: Request, call_next):
        # CSRF: cookie-authenticated mutations must carry the session's token.
        if (request.method not in SAFE_METHODS
                and request.url.path.startswith("/api")
                and request.url.path not in CSRF_EXEMPT):
            auth = deps.get_auth()
            session = auth.session_for_token(deps.session_token(request, settings))
            header = request.headers.get("x-csrf-token", "")
            if not session or not header or header != session["csrf_token"]:
                return JSONResponse(
                    status_code=403,
                    content={"detail": "CSRF token missing or invalid", "code": "csrf"})
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "same-origin")
        if request.url.path.startswith("/api"):
            response.headers.setdefault("Cache-Control", "no-store")
        return response

    @app.exception_handler(ApiError)
    async def api_error_handler(request: Request, exc: ApiError):
        return JSONResponse(status_code=exc.status_code,
                            content={"detail": exc.detail, "code": exc.code})

    @app.exception_handler(Exception)
    async def unhandled_error_handler(request: Request, exc: Exception):
        logger.exception("Unhandled error on %s %s", request.method, request.url.path)
        return JSONResponse(status_code=500,
                            content={"detail": "Internal server error",
                                     "code": "internal_error"})

    app.include_router(auth.router)
    app.include_router(files.router)
    app.include_router(storage.router)
    app.include_router(samba.router)
    app.include_router(system.router)
    app.include_router(admin.router)
    app.include_router(permissions.router)
    app.include_router(terminal.router)

    @app.get("/api/health")
    def health():
        return {"status": "ok", "version": __version__}

    # ---------------------------------------------------------- SPA static hosting
    dist = Path(__file__).resolve().parent.parent.parent / "frontend" / "dist"
    if dist.is_dir():
        app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

        @app.get("/{full_path:path}")
        def spa(full_path: str):
            candidate = dist / full_path
            if full_path and candidate.is_file() and ".." not in full_path:
                return FileResponse(candidate)
            return FileResponse(dist / "index.html")

    logger.info("%s %s ready (samba_admin=%s, roots=%s)",
                settings.app_name, __version__, settings.samba_admin_enabled,
                [r.name for r in settings.storage_roots])
    return app


app = create_app()
