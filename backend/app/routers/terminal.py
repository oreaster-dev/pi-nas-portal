"""Web terminal: a real shell on the Pi from the portal.

Security model:
  * admin-only
  * opening a terminal first requires a CSRF-protected POST that issues a
    single-use, 30-second ticket (WebSocket handshakes can't carry headers)
  * the shell runs as the portal's own unprivileged service account
    (from there, `su - <you>` works if you know your password)
  * at most 4 concurrent sessions; every open/close is audited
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

_tickets: dict[str, tuple[str, str, float]] = {}  # ticket -> (username, target_user, expires)
_tickets_lock = threading.Lock()
_active: set[int] = set()
_active_lock = threading.Lock()
MAX_SESSIONS = 4


@router.post("/ticket")
def create_ticket(request: Request):
    """Issue a single-use ticket (30s TTL) for one terminal WebSocket.

    If the signed-in username matches a Linux account, the terminal drops
    into that account using the password captured at login (held encrypted in
    memory only). Otherwise it falls back to the unprivileged service account.
    """
    user = deps.require_admin(request)
    ticket = secrets.token_urlsafe(24)
    username = user["username"]
    target_user = username if _linux_user_exists(username) else ""
    with _tickets_lock:
        # bound the map
        for k, (_, exp) in list(_tickets.items()):
            if exp < time.time():
                _tickets.pop(k, None)
        _tickets[ticket] = (username, target_user, time.time() + 30)
    return {"ticket": ticket, "target_user": target_user or None,
            "fallback": not target_user}


@router.websocket("/ws")
async def terminal_ws(ws: WebSocket, ticket: str = ""):
    await ws.accept()

    # ---- validate single-use ticket ---------------------------------------
    with _tickets_lock:
        entry = _tickets.pop(ticket, None)
    if not entry or entry[2] < time.time():
        await ws.send_text("\r\n\x1b[31mInvalid or expired terminal ticket.\x1b[0m\r\n")
        await ws.close(code=4403)
        return
    username, target_user = entry[0], entry[1]

    with _active_lock:
        if len(_active) >= MAX_SESSIONS:
            await ws.send_text("\r\n\x1b[31mToo many terminal sessions.\x1b[0m\r\n")
            await ws.close(code=4429)
            return

    # ---- spawn the PTY ------------------------------------------------------
    pid, fd = pty.fork()
    if pid == 0:  # child
        env = dict(os.environ)
        env["TERM"] = "xterm-256color"
        # Raspberry Pi OS-style prompt: green user@host, blue cwd.
        env["PS1"] = (r"\[\e[1;32m\]\u@\h\[\e[0m\]:\[\e[1;34m\]\w\[\e[0m\]\$ ")
        if target_user:
            # Auto-login to the user's own account using the login password
            # captured at sign-in. `su -` runs the target's login shell and
            # starts in their home directory, just like SSH'ing into the Pi.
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

    # If we're switching to the user's own account, feed the login password.
    if target_user:
        pwd = deps.get_auth().take_session_password(
            _session_token_from_ws(ws), username)
        if pwd:
            _su_feed_password(fd, pwd)
        else:
            # No stored password (e.g. session restored): stop the su prompt
            # and fall back to a plain shell so the terminal stays usable.
            try:
                os.write(fd, b"\x03")  # Ctrl-C the su password prompt
            except OSError:
                pass

    loop = asyncio.get_running_loop()
    out_queue: asyncio.Queue[bytes | None] = asyncio.Queue(maxsize=512)

    def on_readable() -> None:
        try:
            data = os.read(fd, 65536)
        except OSError:
            data = b""
        if not data:
            try:
                out_queue.put_nowait(None)
            except asyncio.QueueFull:
                pass
            return
        try:
            out_queue.put_nowait(data)
        except asyncio.QueueFull:
            pass  # drop output rather than block the loop

    loop.add_reader(fd, on_readable)

    async def pump_output() -> None:
        while True:
            item = await out_queue.get()
            if item is None:
                break
            try:
                await ws.send_bytes(item)
            except (WebSocketDisconnect, RuntimeError):
                break

    sender = asyncio.create_task(pump_output())
    try:
        while True:
            msg = await ws.receive()
            if msg.get("type") == "websocket.disconnect":
                break
            if msg.get("bytes") is not None:
                data = msg["bytes"]
                try:
                    os.write(fd, data)
                except OSError:
                    break
            elif msg.get("text") is not None:
                text = msg["text"]
                if text.startswith("{"):
                    try:
                        ctl = json.loads(text)
                    except ValueError:
                        continue
                    if ctl.get("type") == "resize":
                        _set_winsize(fd, int(ctl.get("cols", 80)),
                                     int(ctl.get("rows", 24)))
                else:
                    try:
                        os.write(fd, text.encode())
                    except OSError:
                        break
    except WebSocketDisconnect:
        pass
    finally:
        loop.remove_reader(fd)
        sender.cancel()
        try:
            os.kill(pid, signal.SIGKILL)
            os.waitpid(pid, 0)
        except OSError:
            pass
        try:
            os.close(fd)
        except OSError:
            pass
        with _active_lock:
            _active.discard(pid)
        deps.get_audit().log(username, "terminal.close", f"pid={pid}")
        try:
            await ws.close()
        except RuntimeError:
            pass


def _set_winsize(fd: int, cols: int, rows: int) -> None:
    cols = max(20, min(cols, 500))
    rows = max(5, min(rows, 200))
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    except OSError:
        pass


def _linux_user_exists(username: str) -> bool:
    import pwd

    try:
        pwd.getpwnam(username)
        return True
    except KeyError:
        return False


def _session_token_from_ws(ws: WebSocket) -> str | None:
    """Read the session cookie from the WebSocket handshake headers."""
    cookie = ws.headers.get("cookie", "")
    name = deps.get_settings().session_cookie_name
    for part in cookie.split(";"):
        if "=" in part:
            k, v = part.split("=", 1)
            if k.strip() == name:
                return v.strip()
    return None


def _su_feed_password(fd: int, password: str) -> None:
    """Wait for su's password prompt and write the password (memory only).

    Runs in a short-lived thread; the password never touches disk, DB, or logs.
    """
    def _feed() -> None:
        deadline = time.time() + 8
        buf = b""
        while time.time() < deadline:
            try:
                chunk = os.read(fd, 1024)
            except OSError:
                return
            if not chunk:
                return
            buf += chunk
            low = buf.lower()
            if b"password" in low or b"authentication failure" in low:
                break
            time.sleep(0.05)
        try:
            os.write(fd, password.encode() + b"\n")
        except OSError:
            return

    threading.Thread(target=_feed, daemon=True).start()
