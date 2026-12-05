"""Lightweight system monitoring built on /proc and /sys (no agents)."""
from __future__ import annotations

import os
import platform
import socket
import time
from pathlib import Path

_prev_cpu: tuple[float, float] | None = None
_prev_net: tuple[float, float, float] | None = None  # ts, rx, tx


def _read(path: str) -> str:
    try:
        return Path(path).read_text().strip()
    except OSError:
        return ""


def cpu_percent() -> float:
    global _prev_cpu
    line = _read("/proc/stat").splitlines()[0] if Path("/proc/stat").exists() else ""
    parts = [float(x) for x in line.split()[1:8]] if line.startswith("cpu") else []
    if len(parts) < 4:
        return 0.0
    idle = parts[3] + (parts[4] if len(parts) > 4 else 0.0)
    total = sum(parts)
    now = time.monotonic()
    if _prev_cpu is None:
        _prev_cpu = (total, idle)
        time.sleep(0.08)
        return cpu_percent()
    ptotal, pidle = _prev_cpu
    _prev_cpu = (total, idle)
    dt, di = total - ptotal, idle - pidle
    return round(max(0.0, min(100.0, (1 - di / dt) * 100)), 1) if dt > 0 else 0.0


def memory() -> dict:
    info: dict[str, int] = {}
    for line in _read("/proc/meminfo").splitlines():
        parts = line.split()
        if len(parts) >= 2:
            info[parts[0].rstrip(":")] = int(parts[1]) * 1024
    total = info.get("MemTotal", 0)
    avail = info.get("MemAvailable", 0)
    swap_total = info.get("SwapTotal", 0)
    swap_free = info.get("SwapFree", 0)
    return {
        "total": total, "available": avail, "used": total - avail,
        "percent": round((total - avail) / total * 100, 1) if total else 0.0,
        "swap_total": swap_total, "swap_used": swap_total - swap_free,
    }


def network() -> dict:
    global _prev_net
    rx = tx = 0
    for line in _read("/proc/net/dev").splitlines()[2:]:
        if ":" not in line:
            continue
        iface, rest = line.split(":", 1)
        if iface.strip() == "lo":
            continue
        cols = rest.split()
        if len(cols) >= 9:
            rx += int(cols[0]); tx += int(cols[8])
    now = time.monotonic()
    rx_rate = tx_rate = 0.0
    if _prev_net is not None:
        pts, prx, ptx = _prev_net
        dt = now - pts
        if dt > 0:
            rx_rate = max(0.0, (rx - prx) / dt)
            tx_rate = max(0.0, (tx - ptx) / dt)
    _prev_net = (now, rx, tx)
    return {"rx_bytes": rx, "tx_bytes": tx,
            "rx_rate": round(rx_rate, 1), "tx_rate": round(tx_rate, 1)}


def temperature_c() -> float | None:
    for zone in sorted(Path("/sys/class/thermal").glob("thermal_zone*/temp")):
        try:
            return round(int(zone.read_text().strip()) / 1000.0, 1)
        except (OSError, ValueError):
            continue
    return None


def pi_model() -> str:
    for p in ("/proc/device-tree/model", "/sys/firmware/devicetree/base/model"):
        try:
            return Path(p).read_bytes().decode(errors="replace").replace("\x00", "").strip()
        except OSError:
            continue
    return platform.machine()


def overview() -> dict:
    try:
        load1, load5, load15 = os.getloadavg()
    except OSError:
        load1 = load5 = load15 = 0.0
    return {
        "hostname": socket.gethostname(),
        "model": pi_model(),
        "kernel": platform.release(),
        "uptime_sec": float(_read("/proc/uptime").split()[0]) if _read("/proc/uptime") else 0,
        "load": [round(load1, 2), round(load5, 2), round(load15, 2)],
        "cpu_percent": cpu_percent(),
        "cpu_count": os.cpu_count() or 1,
        "memory": memory(),
        "network": network(),
        "temperature_c": temperature_c(),
        "time": time.time(),
    }
