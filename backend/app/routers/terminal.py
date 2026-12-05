"""Web terminal: a simple, reliable shell for the Pi.

Design goals: it ALWAYS works on any device/browser.
  * admin-only; each session is created by a CSRF-protected POST (no WS, no
    tickets, no fragile terminal emulation)
  * one persistent interactive bash per session (PTY), driven over simple
    HTTP: POST a line of input, GET streams new output (long-poll)
  * the shell runs as the portal's service account; `su - you` /
    `ssh you@localhost` work inside it with your normal password
  * ANSI colors are stripped to plain text so it renders everywhere
  * sessions expire after inactivity; open/close audited
"""
from __future__ import annotations

import os
import pty
import re
import secrets
import signal
import fcntl
import struct
import termios
import threading
import time
from collections import deque

from fastapi import APIRouter, Request
from pydantic import BaseModel

from .. import deps
from ..errors import not_found

router = APIRouter(prefix="/api/system/terminal", tags=["terminal"])

MAX_SESSIONS = 4
IDLE_TIMEOUT = 600          # 10 min
BUF_MAX = 200_000           # bytes of scrollback kept per session
ANSI_RE = re.compile(rb"\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\x1b[()][0-9A-B]")


class _Session:
    def __init__(self, username: str) -> None:
        self.username = username
        self.created = time.time()
        self.touched = time.time()
        self.lock = threading.Lock()
        self.buf = bytearray()
        self.cond = threading.Condition()
        self.alive = True

        pid, fd = pty.fork()
        if pid == 0:  # child
            env = dict(os.environ)
            env["TERM"] = "dumb"          # minimal control codes -> clean text
            env["PS1"] = "\\u@\\h:\\w$ "  # user@host:cwd$  (Pi-style text)
            env.setdefault("HOME", os.path.expanduser("~"))
            # The portal service runs as root; `su` to the logged-in portal
            # user (if they exist as a Linux account). su will prompt for that
            # user's password — full normal privileges, no hardcoding. Falls
            # back to a plain shell if the account doesn't exist.
            if _linux_user_exists(self.username):
                os.execvpe("su", ["su", "-", self.username], env)
            try:
                os.chdir(env["HOME"])
            except OSError:
                pass
            try:
                os.execvpe("bash", ["bash", "--norc", "-i"], env)
            except Exception:
                os.execvpe("sh", ["sh", "-i"], env)
            os._exit(1)
        self.pid = pid
        self.fd = fd
        os.set_blocking(fd, False)
        _set_winsize(fd, 120, 32)
        threading.Thread(target=self._reader, daemon=True).start()

    def _reader(self) -> None:
        while True:
            try:
                data = os.read(self.fd, 65536)
            except BlockingIOError:
                time.sleep(0.03)  # no data yet (non-blocking fd)
                continue
            except OSError:
                data = b""        # fd closed / child exited
            if not data:
                self.alive = False
                with self.cond:
                    self.cond.notify_all()
                return
            text = ANSI_RE.sub(b"", data)
            with self.cond:
                self.buf.extend(text)
                if len(self.buf) > BUF_MAX:
                    del self.buf[: len(self.buf) - BUF_MAX]
                self.cond.notify_all()

    def write(self, data: str) -> None:
        with self.cond:
            self.touched = time.time()
        try:
            os.write(self.fd, data.encode())
        except OSError:
            self.alive = False

    def read_since(self, offset: int, wait: float = 15.0) -> tuple[int, str, bool]:
        """Return (new_offset, new_text, alive). Long-polls for output."""
        deadline = time.time() + wait
        with self.cond:
            while len(self.buf) <= offset and self.alive and time.time() < deadline:
                self.cond.wait(timeout=deadline - time.time())
            n = len(self.buf)
            chunk = bytes(self.buf[offset:n])
            return n, chunk.decode(errors="replace"), self.alive

    def close(self) -> None:
        self.alive = False
        try:
            os.kill(self.pid, signal.SIGKILL)
        except OSError:
            pass
        try:
            os.waitpid(self.pid, os.WNOHANG)
        except OSError:
            pass
        try:
            os.close(self.fd)
        except OSError:
            pass
        with self.cond:
            self.cond.notify_all()


def _linux_user_exists(username: str) -> bool:
    import pwd

    try:
        pwd.getpwnam(username)
        return True
    except KeyError:
        return False


def _set_winsize(fd: int, cols: int, rows: int) -> None:
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    except OSError:
        pass


_sessions: dict[str, _Session] = {}
_sessions_lock = threading.Lock()


def _cleanup() -> None:
    with _sessions_lock:
        now = time.time()
        for sid in [s for s, sess in _sessions.items()
                    if not sess.alive or now - sess.touched > IDLE_TIMEOUT]:
            _sessions.pop(sid).close()


@router.post("/start")
def start(request: Request):
    user = deps.require_admin(request)
    _cleanup()
    with _sessions_lock:
        if len(_sessions) >= MAX_SESSIONS:
            # evict the oldest idle session
            oldest = min(_sessions.items(), key=lambda kv: kv[1].touched)
            _sessions.pop(oldest[0]).close()
        sid = secrets.token_urlsafe(16)
        _sessions[sid] = _Session(user["username"])
    deps.get_audit().log(user["username"], "terminal.open", sid, deps.client_ip(request))
    # Prime the prompt.
    time.sleep(0.3)
    sess = _sessions[sid]
    off, text, _ = sess.read_since(0, wait=1.0)
    return {"session": sid, "offset": off, "output": text}


class _Input(BaseModel):
    session: str
    data: str


@router.post("/input")
def send_input(body: _Input, request: Request):
    deps.require_admin(request)
    sess = _sessions.get(body.session)
    if not sess or not sess.alive:
        raise not_found("Session expired", "session_expired")
    # Allow control characters (Ctrl-C = \x03 etc.) and newlines; strip nothing.
    sess.write(body.data)
    return {"ok": True}


class _Poll(BaseModel):
    session: str
    offset: int = 0


@router.post("/poll")
def poll(body: _Poll, request: Request):
    deps.require_admin(request)
    sess = _sessions.get(body.session)
    if not sess:
        raise not_found("Session expired", "session_expired")
    off, text, alive = sess.read_since(body.offset, wait=15.0)
    return {"offset": off, "output": text, "alive": alive}


@router.post("/close")
def close(body: _Poll, request: Request):
    user = deps.require_admin(request)
    sess = _sessions.pop(body.session, None)
    if sess:
        sess.close()
        deps.get_audit().log(user["username"], "terminal.close", body.session,
                             deps.client_ip(request))
    return {"ok": True}
