"""Web terminal: a real shell on the Pi from the portal.

Security model:
  * admin-only (require_admin on the ticket endpoint)
  * a terminal is opened via a single-use, 30-second ticket minted by a
    CSRF-protected POST (WebSocket handshakes can't carry headers)
  * if the signed-in username matches a Linux account, the shell becomes that
    user via `su -`, fed by the login password held encrypted in memory only
    (never on disk, in the DB, or in logs). Otherwise it runs as the portal's
    unprivileged service account.
  * at most a few concurrent sessions; open/close are audited
"""
from __future__ import annotations

import asyncio
import fcntl
import json
import os
import pty
import secrets
import signal
import struct
import termios
import threading
import time

from fastapi import APIRouter, Request, WebSocket, WebSocketDisconnect

from .. import deps

router = APIRouter(prefix="/api/system/terminal", tags=["terminal"])

# ticket -> (username, target_user, expires_epoch)
_tickets: dict[str, tuple[str, str, float]] = {}
_tickets_lock = threading.Lock()
_active: set[int] = set()
_active_lock = threading.Lock()
MAX_SESSIONS = 4


def _linux_user_exists(username: str) -> bool:
    import pwd

    try:
        pwd.getpwnam(username)
        return True
    except KeyError:
        return False


def _session_token_from_ws(ws: WebSocket) -> str | None:
    cookie = ws.headers.get("cookie", "")
    name = deps.get_settings().session_cookie_name
    for part in cookie.split(";"):
        if "=" in part:
            k, v = part.split("=", 1)
            if k.strip() == name:
                return v.strip()
    return None


def _set_winsize(fd: int, cols: int, rows: int) -> None:
    cols = max(20, min(cols, 500))
    rows = max(5, min(rows, 200))
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    except OSError:
        pass


@router.post("/ticket")
def create_ticket(request: Request):
    user = deps.require_admin(request)
    ticket = secrets.token_urlsafe(24)
    username = user["username"]
    target_user = username if _linux_user_exists(username) else ""
    with _tickets_lock:
        for k, (_, _, exp) in list(_tickets.items()):
            if exp < time.time():
                _tickets.pop(k, None)
        _tickets[ticket] = (username, target_user, time.time() + 30)
    return {"ticket": ticket, "target_user": target_user or None,
            "fallback": not target_user}


async def _safe_close(ws: WebSocket, code: int = 1000) -> None:
    try:
        await ws.close(code=code)
    except (WebSocketDisconnect, RuntimeError, Exception):
        pass  # socket already gone — nothing to do


@router.websocket("/ws")
async def terminal_ws(ws: WebSocket, ticket: str = ""):
    await ws.accept()

    with _tickets_lock:
        entry = _tickets.pop(ticket, None)
    if not entry or entry[2] < time.time():
        await ws.send_text("\r\n\x1b[31mInvalid or expired terminal ticket.\x1b[0m\r\n")
        await _safe_close(ws, 4403)
        return
    username, target_user = entry[0], entry[1]

    with _active_lock:
        if len(_active) >= MAX_SESSIONS:
            await ws.send_text("\r\n\x1b[31mToo many terminal sessions.\x1b[0m\r\n")
            await _safe_close(ws, 4429)
            return

    pid, fd = pty.fork()
    if pid == 0:  # child
        env = dict(os.environ)
        env["TERM"] = "xterm-256color"
        env["PS1"] = r"\[\e[1;32m\]\u@\h\[\e[0m\]:\[\e[1;34m\]\w\[\e[0m\]\$ "
        if target_user:
            os.execvpe("su", ["su", "-", target_user], env)
        env.setdefault("HOME", "/tmp")
        try:
            os.execvpe("bash", ["bash", "-l"], env)
        except Exception:
            os.execvpe("sh", ["sh"], env)
        os._exit(1)

    with _active_lock:
        _active.add(pid)
    deps.get_audit().log(username, "terminal.open",
                         f"pid={pid} user={target_user or 'service'}")
    _set_winsize(fd, 80, 24)
    os.set_blocking(fd, False)

    # Password to feed su, taken once (single-use) from the login session.
    su_password = None
    if target_user:
        su_password = deps.get_auth().take_session_password(
            _session_token_from_ws(ws), username)
        if not su_password:
            try:  # no stored password: cancel su, land in the service shell
                os.write(fd, b"\x03")
            except OSError:
                pass

    loop = asyncio.get_running_loop()
    out_queue: asyncio.Queue[bytes | None] = asyncio.Queue(maxsize=256)
    su_state = {"password": su_password, "sent": False, "buf": b""}
    child_dead = {"v": False}

    def reap() -> None:
        try:
            os.waitpid(pid, os.WNOHANG)
        except OSError:
            pass

    def on_readable() -> None:
        try:
            data = os.read(fd, 65536)
        except OSError:
            data = b""
        if not data:
            child_dead["v"] = True
            try:
                out_queue.put_nowait(None)
            except asyncio.QueueFull:
                pass
            return
        if su_state["password"] and not su_state["sent"]:
            su_state["buf"] = (su_state["buf"] + data)[-256:]
            if b"assword" in su_state["buf"].lower():
                su_state["sent"] = True
                try:
                    os.write(fd, su_state["password"].encode() + b"\n")
                except OSError:
                    pass
                su_state["password"] = None
        try:
            out_queue.put_nowait(data)
        except asyncio.QueueFull:
            pass

    loop.add_reader(fd, on_readable)

    async def pump_output() -> None:
        while True:
            try:
                item = await out_queue.get()
            except asyncio.CancelledError:
                break
            if item is None:
                break
            try:
                await ws.send_bytes(item)
            except (WebSocketDisconnect, RuntimeError, Exception):
                break

    sender = asyncio.create_task(pump_output())
    try:
        while True:
            msg = await ws.receive()
            mtype = msg.get("type")
            if mtype == "websocket.disconnect":
                break
            data = msg.get("bytes")
            if data:
                try:
                    os.write(fd, data)
                except OSError:
                    break
                continue
            text = msg.get("text")
            if text:
                if text.startswith("{"):
                    try:
                        ctl = json.loads(text)
                    except ValueError:
                        continue
                    if ctl.get("type") == "resize":
                        _set_winsize(fd, int(ctl.get("cols", 80)), int(ctl.get("rows", 24)))
                else:
                    try:
                        os.write(fd, text.encode())
                    except OSError:
                        break
            if child_dead["v"]:
                break
    except (WebSocketDisconnect, RuntimeError, Exception):
        pass
    finally:
        loop.remove_reader(fd)
        sender.cancel()
        try:
            await sender
        except (asyncio.CancelledError, Exception):
            pass
        try:
            os.kill(pid, signal.SIGKILL)
        except OSError:
            pass
        reap()
        try:
            os.close(fd)
        except OSError:
            pass
        with _active_lock:
            _active.discard(pid)
        deps.get_audit().log(username, "terminal.close", f"pid={pid}")
        await _safe_close(ws)
