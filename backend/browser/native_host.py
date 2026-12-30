"""Native Messaging Host bridge for Chrome, Edge, Brave, and Firefox WebExtensions.

Follows the Chromium/WebExtensions Native Messaging protocol:
- 4-byte native-endian unsigned int length prefix followed by UTF-8 JSON payload.
Supports 100% portless forwarding via `data_dir/ipc_bus/` as well as dynamic localhost HTTP fallback.
"""

from __future__ import annotations

import json
import os
import struct
import sys
import time
import urllib.request
import uuid
from pathlib import Path
from typing import IO, Any

HOST_NAME = "com.hyperdownload.manager"


def read_native_message(stream: IO[bytes] | None = None) -> dict[str, Any] | None:
    """Read a single 4-byte length-prefixed JSON message from stdin (or provided byte stream)."""
    src = stream or sys.stdin.buffer
    raw_length = src.read(4)
    if not raw_length or len(raw_length) < 4:
        return None
    msg_len = struct.unpack("=I", raw_length)[0]
    if msg_len <= 0 or msg_len > 10 * 1024 * 1024:
        raise ValueError(f"Invalid native message length: {msg_len}")
    payload = src.read(msg_len)
    return json.loads(payload.decode("utf-8"))


def write_native_message(message: dict[str, Any], stream: IO[bytes] | None = None) -> None:
    """Write a 4-byte length-prefixed JSON message to stdout (or provided byte stream)."""
    dst = stream or sys.stdout.buffer
    encoded = json.dumps(message).encode("utf-8")
    dst.write(struct.pack("=I", len(encoded)))
    dst.write(encoded)
    dst.flush()


def _resolve_route_for_action(action: str) -> tuple[str, str]:
    if action == "extract_media":
        return "POST", "/api/browser/extract-media"
    if action == "get_config":
        return "GET", "/api/browser/config"
    if action == "update_config":
        return "POST", "/api/browser/config"
    return "POST", "/api/browser/intercept"


def _forward_via_portless_ipc_bus(
    message: dict[str, Any],
    data_dir: Path,
    timeout_sec: float = 12.0,
) -> dict[str, Any] | None:
    """Forward a browser message to the running engine via `data_dir/ipc_bus/` without any TCP ports."""
    bus_dir = data_dir / "ipc_bus"
    req_dir = bus_dir / "requests"
    res_dir = bus_dir / "responses"
    if not req_dir.exists() or not res_dir.exists():
        return None

    action = str(message.get("action") or "add_download")
    method, route_path = _resolve_route_for_action(action)
    req_id = f"nh_{uuid.uuid4().hex}"
    tmp_req = req_dir / f"{req_id}.tmp"
    final_req = req_dir / f"{req_id}.json"
    res_file = res_dir / f"{req_id}.json"

    try:
        tmp_req.write_text(
            json.dumps(
                {
                    "method": method,
                    "path": route_path,
                    "body": None if method == "GET" else message,
                }
            ),
            encoding="utf-8",
        )
        tmp_req.replace(final_req)

        deadline = time.monotonic() + timeout_sec
        while time.monotonic() < deadline:
            if res_file.exists():
                raw = res_file.read_text(encoding="utf-8")
                res_file.unlink(missing_ok=True)
                parsed = json.loads(raw)
                return parsed.get("data") or {"ok": False, "error": "Empty IPC response"}
            time.sleep(0.04)
    except Exception:
        pass
    finally:
        tmp_req.unlink(missing_ok=True)
        final_req.unlink(missing_ok=True)
    return None


def _resolve_dynamic_backend_url(default_url: str, data_dir: Path | None) -> str:
    if data_dir:
        endpoint_file = data_dir / "engine_endpoint.json"
        if endpoint_file.exists():
            try:
                info = json.loads(endpoint_file.read_text(encoding="utf-8"))
                port = info.get("port")
                host = info.get("host") or "127.0.0.1"
                if isinstance(port, int) and port > 0:
                    return f"http://{host}:{port}"
            except Exception:
                pass
    return default_url


def forward_to_backend(
    message: dict[str, Any],
    backend_url: str = "http://127.0.0.1:17650",
    data_dir: Path | None = None,
) -> dict[str, Any]:
    """Forward a browser extension payload to the running HyperDownload backend server."""
    action = message.get("action", "add_download")
    if action == "ping":
        return {"ok": True, "host": HOST_NAME, "status": "connected"}

    # 1. Try 100% portless file IPC bus first if data_dir is configured
    if data_dir is not None:
        ipc_reply = _forward_via_portless_ipc_bus(message, data_dir=Path(data_dir))
        if ipc_reply is not None:
            return ipc_reply

    # 2. Fallback to dynamic or configured HTTP endpoint
    resolved_base = _resolve_dynamic_backend_url(backend_url, data_dir).rstrip("/")
    method, route_path = _resolve_route_for_action(action)
    endpoint = f"{resolved_base}{route_path}"

    if method == "GET":
        req = urllib.request.Request(endpoint, method="GET")
        try:
            with urllib.request.urlopen(req, timeout=5.0) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception as exc:
            return {"ok": False, "error": f"Backend unreachable: {exc}"}

    data = json.dumps(message).encode("utf-8")
    req = urllib.request.Request(
        endpoint,
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=15.0) as resp:
            body = resp.read().decode("utf-8")
            return json.loads(body)
    except Exception as exc:
        return {"ok": False, "error": f"Backend unreachable: {exc}"}


def _resolve_default_data_dir(
    platform: str | None = None,
    home_dir: Path | None = None,
) -> Path | None:
    """Resolve the default Electron userData/data directory across Windows, macOS, and Linux."""
    env_dir = os.environ.get("IDM_DATA_DIR")
    if env_dir:
        return Path(env_dir)

    plat = platform or sys.platform
    home = Path(home_dir) if home_dir is not None else Path.home()

    candidates: list[Path] = []
    if plat == "win32" and os.environ.get("APPDATA"):
        appdata = Path(os.environ["APPDATA"])
        candidates.extend([
            appdata / "HyperDownload Manager" / "data",
            appdata / "hyperdownload-manager" / "data",
        ])
    elif plat == "darwin":
        app_support = home / "Library" / "Application Support"
        candidates.extend([
            app_support / "HyperDownload Manager" / "data",
            app_support / "hyperdownload-manager" / "data",
        ])
    else:
        xdg = Path(os.environ.get("XDG_CONFIG_HOME") or (home / ".config"))
        candidates.extend([
            xdg / "HyperDownload Manager" / "data",
            xdg / "hyperdownload-manager" / "data",
        ])

    for candidate in candidates:
        if candidate.exists():
            return candidate
    return None


def run_native_host_loop(
    backend_url: str = "http://127.0.0.1:17650",
    data_dir: Path | None = None,
) -> None:
    """Main loop when launched by Chrome, Edge, Brave, or Firefox as a Native Messaging host."""
    if data_dir is None:
        data_dir = _resolve_default_data_dir()

    while True:
        msg = read_native_message()
        if msg is None:
            break
        reply = forward_to_backend(msg, backend_url=backend_url, data_dir=data_dir)
        write_native_message(reply)


if __name__ == "__main__":
    run_native_host_loop()
