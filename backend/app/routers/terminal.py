"""Web terminal: a real shell on the Pi from the portal.

Simple, robust, secure:
  * admin-only, via a single-use 30s ticket minted by a CSRF-protected POST
  * spawns a plain login shell (bash) as the portal's service account
  * from there you can `ssh localhost`, `su - you`, or run any command —
    the shell itself is a normal interactive TTY
  * no privilege tricks (no su/sudo inside), so it works under systemd
    hardening without "cannot set groups" errors
  * max a few concurrent sessions; open/close audited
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

_tickets: dict[str, tuple[str, float]] = {}  # ticket -> (username, expires)
_tickets_lock = threading.Lock()
_active: set[int] = set()
_active_lock = threading.Lock()
MAX_SESSIONS = 4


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
    with _tickets_lock:
        for k, (_, exp) in list(_tickets.items()):
            if exp < time.time():
                _tickets.pop(k, None)
        _tickets[ticket] = (user["username"], time.time() + 30)
    return {"ticket": ticket}


async def _safe_close(ws: WebSocket, code: int = 1000) -> None:
    try:
        await ws.close(code=code)
    except Exception:
        pass


@router.websocket("/ws")
async def terminal_ws(ws: WebSocket, ticket: str = ""):
    await ws.accept()

    with _tickets_lock:
        entry = _tickets.pop(ticket, None)
    if not entry or entry[1] < time.time():
        await ws.send_text("\r\n\x1b[31mInvalid or expired terminal ticket.\x1b[0m\r\n")
        await _safe_close(ws, 4403)
        return
    username = entry[0]

    with _active_lock:
        if len(_active) >= MAX_SESSIONS:
            await ws.send_text("\r\n\x1b[31mToo many terminal sessions.\x1b[0m\r\n")
            await _safe_close(ws, 4429)
            return

    pid, fd = pty.fork()
    if pid == 0:  # child -> plain login shell, no su
        env = dict(os.environ)
        env["TERM"] = "xterm-256color"
        # Raspberry Pi OS-style prompt: green user@host, blue cwd.
        env["PS1"] = r"\[\e[1;32m\]\u@\h\[\e[0m\]:\[\e[1;34m\]\w\[\e[0m\]\$ "
        env.setdefault("HOME", os.path.expanduser("~"))
        try:
            os.chdir(env["HOME"])
        except OSError:
            pass
        try:
            os.execvpe("bash", ["bash", "-l"], env)
        except Exception:
            os.execvpe("sh", ["sh"], env)
        os._exit(1)

    with _active_lock:
        _active.add(pid)
    deps.get_audit().log(username, "terminal.open", f"pid={pid}")
    _set_winsize(fd, 80, 24)
    os.set_blocking(fd, False)

    loop = asyncio.get_running_loop()
    out_queue: asyncio.Queue[bytes | None] = asyncio.Queue(maxsize=256)
    child_dead = {"v": False}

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
            except Exception:
                break

    sender = asyncio.create_task(pump_output())
    try:
        while True:
            msg = await ws.receive()
            if msg.get("type") == "websocket.disconnect":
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
    except Exception:
        pass
    finally:
        loop.remove_reader(fd)
        sender.cancel()
        try:
            await sender
        except Exception:
            pass
        try:
            os.kill(pid, signal.SIGKILL)
        except OSError:
            pass
        try:
            os.waitpid(pid, os.WNOHANG)
        except OSError:
            pass
        try:
            os.close(fd)
        except OSError:
            pass
        with _active_lock:
            _active.discard(pid)
        deps.get_audit().log(username, "terminal.close", f"pid={pid}")
        await _safe_close(ws)
