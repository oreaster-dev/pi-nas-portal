"""Safe subprocess execution.

Always argument-list based (never shell=True), with timeouts and
structured errors. All command names are fixed by the application;
user input may only ever appear as carefully validated arguments.
"""
from __future__ import annotations

import shutil
import subprocess
from dataclasses import dataclass

from ..errors import ApiError


@dataclass
class CmdResult:
    rc: int
    out: str
    err: str

    @property
    def ok(self) -> bool:
        return self.rc == 0


def have(binary: str) -> bool:
    return shutil.which(binary) is not None


def priv_wrap(args: list[str]) -> list[str]:
    """Prefix with sudo -n when running unprivileged and sudo exists.

    The sudoers fragment shipped in deploy/ restricts the service account to
    exactly these fixed commands. When running as root (dev/tests) or when
    sudo is absent, the command is executed directly.
    """
    if not args:
        return args
    import os

    if hasattr(os, "geteuid") and os.geteuid() != 0 and have("sudo"):
        return ["sudo", "-n", *args]
    return args


def run_cmd(args: list[str], input_text: str | None = None, timeout: int = 20) -> CmdResult:
    if not args or not isinstance(args[0], str):
        raise ApiError(500, "Invalid command invocation")
    try:
        proc = subprocess.run(
            args, input=input_text, capture_output=True, text=True, timeout=timeout,
        )
        return CmdResult(proc.returncode, proc.stdout or "", proc.stderr or "")
    except FileNotFoundError:
        raise ApiError(503, f"Required tool not available on this system: {args[0]}",
                       "tool_unavailable")
    except subprocess.TimeoutExpired:
        raise ApiError(504, f"Command timed out: {args[0]}", "tool_timeout")
