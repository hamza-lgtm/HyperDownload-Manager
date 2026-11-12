"""WebSocket connection pool and real-time event broadcaster."""

from __future__ import annotations

import asyncio
import json
from typing import Any

from aiohttp import WSMsgType, web

from backend.utils.logger import get_logger

logger = get_logger("websocket")


class WebSocketManager:
    """Manages active WebSocket clients and broadcasts download/queue/scheduler events (including portless stdio IPC)."""

    def __init__(self, stdio_active: bool = False) -> None:
        self._clients: set[web.WebSocketResponse] = set()
        self._lock = asyncio.Lock()
        self._stdio_active = stdio_active

    def set_stdio_active(self, active: bool) -> None:
        self._stdio_active = active

    @property
    def client_count(self) -> int:
        return len(self._clients) + (1 if self._stdio_active else 0)

    async def handle_ws(self, request: web.Request) -> web.WebSocketResponse:
        ws = web.WebSocketResponse(heartbeat=25.0)
        await ws.prepare(request)

        async with self._lock:
            self._clients.add(ws)

        try:
            await ws.send_str(json.dumps({"event": "connected", "data": {"status": "ready"}}))
            async for msg in ws:
                if msg.type == WSMsgType.TEXT:
                    if msg.data == "ping":
                        await ws.send_str(json.dumps({"event": "pong", "data": {}}))
                elif msg.type == WSMsgType.ERROR:
                    break
        finally:
            async with self._lock:
                self._clients.discard(ws)

        return ws

    async def broadcast(self, event_type: str, data: dict[str, Any]) -> None:
        payload = json.dumps({"event": event_type, "data": data})
        if self._stdio_active:
            try:
                print(f"__HDM_IPC_EVT__{payload}", flush=True)
            except Exception:
                pass
        if not self._clients:
            return
        stale: list[web.WebSocketResponse] = []
        async with self._lock:
            for ws in self._clients:
                if ws.closed:
                    stale.append(ws)
                    continue
                try:
                    await ws.send_str(payload)
                except Exception:
                    stale.append(ws)
            for s in stale:
                self._clients.discard(s)

    async def close_all(self) -> None:
        async with self._lock:
            clients = list(self._clients)
            self._clients.clear()
        for ws in clients:
            await ws.close()

