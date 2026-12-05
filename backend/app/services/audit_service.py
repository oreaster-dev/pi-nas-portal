"""Audit logging for security-relevant and administrative actions."""
from __future__ import annotations

from ..db import Database, now


class AuditService:
    def __init__(self, db: Database):
        self.db = db

    def log(self, username: str, action: str, detail: str = "", ip: str = "") -> None:
        try:
            self.db.execute(
                "INSERT INTO audit_log(ts,username,action,detail,ip) VALUES(?,?,?,?,?)",
                (now(), username, action, detail[:2000], ip),
            )
        except Exception:
            pass  # auditing must never break the request path

    def list(self, limit: int = 100, offset: int = 0, action: str | None = None) -> list[dict]:
        if action:
            rows = self.db.query(
                "SELECT * FROM audit_log WHERE action=? ORDER BY ts DESC LIMIT ? OFFSET ?",
                (action, limit, offset))
        else:
            rows = self.db.query(
                "SELECT * FROM audit_log ORDER BY ts DESC LIMIT ? OFFSET ?", (limit, offset))
        return [dict(r) for r in rows]
