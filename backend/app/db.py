"""SQLite persistence for application data only.

Stores application accounts, sessions, audit records, favorites, recent
files and cached folder sizes. It deliberately does NOT duplicate the
filesystem or the Samba user database.
"""
from __future__ import annotations

import sqlite3
import threading
import time
from pathlib import Path
from typing import Any, Iterable

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    display_name TEXT DEFAULT '',
    password_hash TEXT,              -- NULL for externally (PAM) authenticated accounts
    is_admin INTEGER DEFAULT 0,
    disabled INTEGER DEFAULT 0,
    auth_source TEXT DEFAULT 'app',  -- 'app' | 'pam'
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    csrf_token TEXT NOT NULL,
    created_at REAL NOT NULL,
    expires_at REAL NOT NULL,
    ip TEXT DEFAULT '',
    user_agent TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts REAL NOT NULL,
    username TEXT DEFAULT '',
    action TEXT NOT NULL,
    detail TEXT DEFAULT '',
    ip TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts DESC);
CREATE TABLE IF NOT EXISTS favorites (
    username TEXT NOT NULL,
    root TEXT NOT NULL,
    path TEXT NOT NULL,
    name TEXT DEFAULT '',
    is_dir INTEGER DEFAULT 0,
    added_at REAL NOT NULL,
    PRIMARY KEY (username, root, path)
);
CREATE TABLE IF NOT EXISTS recent_files (
    username TEXT NOT NULL,
    root TEXT NOT NULL,
    path TEXT NOT NULL,
    name TEXT DEFAULT '',
    is_dir INTEGER DEFAULT 0,
    accessed_at REAL NOT NULL,
    PRIMARY KEY (username, root, path)
);
CREATE TABLE IF NOT EXISTS folder_sizes (
    root TEXT NOT NULL,
    path TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,       -- actual disk usage (st_blocks*512)
    apparent_bytes INTEGER NOT NULL,   -- sum of file lengths
    file_count INTEGER NOT NULL,
    dir_count INTEGER NOT NULL,
    scanned_at REAL NOT NULL,
    scan_id TEXT DEFAULT '',
    PRIMARY KEY (root, path)
);
CREATE TABLE IF NOT EXISTS scans (
    id TEXT PRIMARY KEY,
    root TEXT NOT NULL,
    path TEXT NOT NULL,
    depth INTEGER NOT NULL,
    status TEXT NOT NULL,              -- running|done|cancelled|error
    progress INTEGER DEFAULT 0,        -- directories processed
    error TEXT DEFAULT '',
    started_at REAL NOT NULL,
    finished_at REAL
);
CREATE TABLE IF NOT EXISTS largest_files (
    scan_id TEXT NOT NULL,
    root TEXT NOT NULL,
    path TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    modified REAL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_largest_scan ON largest_files(scan_id, size_bytes DESC);
CREATE TABLE IF NOT EXISTS upload_sessions (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    root TEXT NOT NULL,
    path TEXT NOT NULL,                -- final destination file path (relative)
    size INTEGER NOT NULL,
    received INTEGER DEFAULT 0,
    created_at REAL NOT NULL,
    expires_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""


class Database:
    """Tiny thread-safe wrapper around sqlite3 (WAL mode)."""

    def __init__(self, path: Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._local = threading.local()
        self._write_lock = threading.Lock()
        self._init_schema()

    def connect(self) -> sqlite3.Connection:
        conn = getattr(self._local, "conn", None)
        if conn is None:
            conn = sqlite3.connect(str(self.path), timeout=30)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA foreign_keys=ON")
            conn.execute("PRAGMA busy_timeout=30000")
            self._local.conn = conn
        return conn

    def _init_schema(self) -> None:
        conn = self.connect()
        conn.executescript(SCHEMA)
        conn.commit()

    # ------------------------------------------------------------- helpers
    def execute(self, sql: str, params: Iterable[Any] = ()) -> sqlite3.Cursor:
        with self._write_lock:
            cur = self.connect().execute(sql, tuple(params))
            self.connect().commit()
            return cur

    def executemany(self, sql: str, seq: Iterable[Iterable[Any]]) -> None:
        with self._write_lock:
            self.connect().executemany(sql, [tuple(s) for s in seq])
            self.connect().commit()

    def query(self, sql: str, params: Iterable[Any] = ()) -> list[sqlite3.Row]:
        return list(self.connect().execute(sql, tuple(params)).fetchall())

    def query_one(self, sql: str, params: Iterable[Any] = ()) -> sqlite3.Row | None:
        return self.connect().execute(sql, tuple(params)).fetchone()

    def get_setting(self, key: str, default: str | None = None) -> str | None:
        row = self.query_one("SELECT value FROM settings WHERE key=?", (key,))
        return row["value"] if row else default

    def set_setting(self, key: str, value: str) -> None:
        self.execute(
            "INSERT INTO settings(key,value) VALUES(?,?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, value),
        )


def now() -> float:
    return time.time()
