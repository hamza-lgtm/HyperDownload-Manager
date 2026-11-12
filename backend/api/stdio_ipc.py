"""Portless IPC mechanisms for the HyperDownload Manager backend engine:
1. Standard Input/Output (stdio) JSON-RPC bridge between Electron Main Process and Python Engine.
2. File-backed local IPC message bus (`data_dir/ipc_bus/`) for Native Messaging Host (Chrome/Edge/Firefox)
   so browser integration works even when zero TCP ports are bound.
"""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path
from typing import Any

from aiohttp import web
from multidict import CIMultiDict, CIMultiDictProxy
from yarl import URL

from backend.utils.logger import get_logger

logger = get_logger("stdio_ipc")

IPC_REQ_PREFIX = "__HDM_IPC_REQ__"
IPC_RES_PREFIX = "__HDM_IPC_RES__"
IPC_EVT_PREFIX = "__HDM_IPC_EVT__"
IPC_READY_PREFIX = "__HDM_IPC_READY__"


class InMemoryRequest:
    """Lightweight in-memory request object compatible with aiohttp route resolution and handlers."""

    def __init__(
        self,
        app: web.Application,
        method: str,
        path: str,
        body: Any = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        self.app = app
        self.method = method.upper()
        self.rel_url = URL(path)
        self.path = self.rel_url.path
        self.query = self.rel_url.query
        self._body = body
        self.can_read_body = body is not None
        raw_headers = CIMultiDict(headers or {})
        self.headers = CIMultiDictProxy(raw_headers)
        self.match_info: dict[str, Any] = {}

    async def json(self) -> Any:
        if self._body is None:
            return {}
        if isinstance(self._body, (dict, list)):
            return self._body
        if isinstance(self._body, str):
            return json.loads(self._body)
        return {}


async def dispatch_in_memory(
    app: web.Application,
    method: str,
    path: str,
    body: Any = None,
) -> tuple[int, dict[str, Any]]:
    """Dispatch an API call directly through the aiohttp router in-memory without any TCP socket."""
    req = InMemoryRequest(app=app, method=method, path=path, body=body)
    try:
        match_info = await app.router.resolve(req)  # type: ignore[arg-type]
        if match_info.http_exception is not None:
            return match_info.http_exception.status, {
                "ok": False,
                "error": match_info.http_exception.reason or "Route not found",
            }
        req.match_info = dict(match_info)
        resp: web.StreamResponse = await match_info.handler(req)  # type: ignore[arg-type]
        status = getattr(resp, "status", 200)
        raw_body = getattr(resp, "body", b"{}")
        if isinstance(raw_body, (bytes, bytearray)):
            data = json.loads(raw_body.decode("utf-8") or "{}")
        else:
            data = {}
        return status, data
    except ValueError as exc:
        return 400, {"ok": False, "error": str(exc)}
    except KeyError as exc:
        return 404, {"ok": False, "error": f"Resource not found: {exc}"}
    except Exception as exc:
        logger.exception("Unhandled error in portless IPC request %s %s", method, path)
        return 500, {"ok": False, "error": f"Internal server error: {exc}"}


async def _handle_single_stdio_line(app: web.Application, line: str) -> None:
    payload_str = line[len(IPC_REQ_PREFIX) :].strip()
    if not payload_str:
        return
    try:
        msg = json.loads(payload_str)
    except Exception:
        return

    req_id = str(msg.get("id") or "")
    method = str(msg.get("method") or "GET")
    path = str(msg.get("path") or "/api/health")
    body = msg.get("body")

    status, data = await dispatch_in_memory(app, method=method, path=path, body=body)
    reply = json.dumps({"id": req_id, "status": status, "data": data})
    try:
        print(f"{IPC_RES_PREFIX}{reply}", flush=True)
    except Exception:
        pass


async def run_stdio_ipc_loop(app: web.Application) -> None:
    """Read `__HDM_IPC_REQ__` JSON commands from stdin and emit `__HDM_IPC_RES__` responses to stdout."""
    loop = asyncio.get_running_loop()
    while True:
        try:
            line = await loop.run_in_executor(None, sys.stdin.readline)
            if not line:
                break
            stripped = line.strip()
            if stripped.startswith(IPC_REQ_PREFIX):
                asyncio.create_task(_handle_single_stdio_line(app, stripped))
        except asyncio.CancelledError:
            break
        except Exception as exc:
            logger.debug("Stdio IPC reader error: %s", exc)
            await asyncio.sleep(0.1)


async def run_file_ipc_bus_loop(app: web.Application, data_dir: Path) -> None:
    """Watch `data_dir/ipc_bus/requests` so Native Messaging Host can communicate without any TCP ports."""
    bus_dir = Path(data_dir) / "ipc_bus"
    req_dir = bus_dir / "requests"
    res_dir = bus_dir / "responses"
    req_dir.mkdir(parents=True, exist_ok=True)
    res_dir.mkdir(parents=True, exist_ok=True)

    while True:
        try:
            for req_file in list(req_dir.glob("*.json")):
                try:
                    raw = req_file.read_text(encoding="utf-8")
                    req_file.unlink(missing_ok=True)
                    payload = json.loads(raw)
                except Exception:
                    req_file.unlink(missing_ok=True)
                    continue

                req_id = req_file.stem
                method = str(payload.get("method") or "POST")
                path = str(payload.get("path") or "/api/browser/intercept")
                body = payload.get("body")

                status, data = await dispatch_in_memory(app, method=method, path=path, body=body)
                tmp_res = res_dir / f"{req_id}.tmp"
                final_res = res_dir / f"{req_id}.json"
                tmp_res.write_text(json.dumps({"status": status, "data": data}), encoding="utf-8")
                tmp_res.replace(final_res)
        except asyncio.CancelledError:
            break
        except Exception as exc:
            logger.debug("File IPC bus error: %s", exc)
        await asyncio.sleep(0.08)

