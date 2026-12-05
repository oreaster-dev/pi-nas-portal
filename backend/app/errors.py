"""API error type and helpers."""
from __future__ import annotations


class ApiError(Exception):
    def __init__(self, status_code: int, detail: str, code: str = "error"):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail
        self.code = code


def bad_request(detail: str, code: str = "bad_request") -> ApiError:
    return ApiError(400, detail, code)


def unauthorized(detail: str = "Authentication required", code: str = "unauthorized") -> ApiError:
    return ApiError(401, detail, code)


def forbidden(detail: str = "Permission denied", code: str = "forbidden") -> ApiError:
    return ApiError(403, detail, code)


def not_found(detail: str = "Not found", code: str = "not_found") -> ApiError:
    return ApiError(404, detail, code)


def conflict(detail: str, code: str = "conflict") -> ApiError:
    return ApiError(409, detail, code)


def too_large(detail: str, code: str = "too_large") -> ApiError:
    return ApiError(413, detail, code)


def admin_disabled() -> ApiError:
    return ApiError(
        403,
        "Samba administration is disabled. Enable it explicitly in the "
        "application configuration (PINAS_SAMBA_ADMIN_ENABLED=true) to use this feature.",
        "admin_disabled",
    )
