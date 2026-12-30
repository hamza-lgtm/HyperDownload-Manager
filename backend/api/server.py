"""aiohttp REST and WebSocket server exposing all backend capabilities."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from aiohttp import web

from backend.api.auth import create_cors_and_auth_middleware
from backend.api.websocket_manager import WebSocketManager
from backend.core.orchestrator import DownloadOrchestrator
from backend.database.db import Database
from backend.engine.torrent_engine import has_libtorrent
from backend.media.extractor import has_ffmpeg
from backend.utils.logger import get_logger

logger = get_logger("api_server")

DB_KEY = web.AppKey("db", Database)
ORCHESTRATOR_KEY = web.AppKey("orchestrator", DownloadOrchestrator)
WS_MANAGER_KEY = web.AppKey("ws_manager", WebSocketManager)


def create_app(
    db_path: Path,
    project_root: Path,
    data_dir: Path,
    api_token: str = "",
    stdio_ipc: bool = False,
) -> web.Application:
    """Construct the aiohttp web.Application with routes, lifecycle hooks, and auth middleware."""
    ws_manager = WebSocketManager(stdio_active=stdio_ipc)
    db = Database(db_path=db_path)
    orchestrator = DownloadOrchestrator(
        db=db,
        project_root=project_root,
        data_dir=data_dir,
        broadcaster=ws_manager.broadcast,
    )

    app = web.Application(middlewares=[create_cors_and_auth_middleware(api_token)])
    app[DB_KEY] = db
    app[ORCHESTRATOR_KEY] = orchestrator
    app[WS_MANAGER_KEY] = ws_manager

    async def on_startup(_app: web.Application) -> None:
        await orchestrator.initialize()

    async def on_cleanup(_app: web.Application) -> None:
        await orchestrator.shutdown()
        await ws_manager.close_all()
        db.close()

    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)

    # -------------------- Health & Stats --------------------

    async def health(_req: web.Request) -> web.Response:
        return web.json_response(
            {
                "ok": True,
                "service": "hyperdownload-backend",
                "ffmpeg_available": has_ffmpeg(),
                "bittorrent_available": has_libtorrent(),
            }
        )

    async def get_stats(_req: web.Request) -> web.Response:
        stats = db.get_statistics()
        total_speed = orchestrator.get_current_total_speed()
        stats["current_total_speed"] = round(total_speed, 2)
        stats["ffmpeg_available"] = has_ffmpeg()
        stats["bittorrent_available"] = has_libtorrent()
        return web.json_response({"ok": True, "stats": stats})

    # -------------------- Downloads --------------------

    async def list_downloads(_req: web.Request) -> web.Response:
        items = [d.to_dict() for d in orchestrator.list_downloads()]
        return web.json_response({"ok": True, "downloads": items})

    async def get_download(req: web.Request) -> web.Response:
        dl_id = req.match_info["id"]
        item = orchestrator.get_download(dl_id)
        if not item:
            return web.json_response({"ok": False, "error": "Download not found"}, status=404)
        return web.json_response({"ok": True, "download": item.to_dict()})

    async def probe_url(req: web.Request) -> web.Response:
        body: dict[str, Any] = await req.json()
        url = str(body.get("url") or "").strip()
        headers = body.get("headers") if isinstance(body.get("headers"), dict) else None
        result = await orchestrator.probe_url(url, headers=headers)
        return web.json_response({"ok": True, "probe": result})

    async def extract_media(req: web.Request) -> web.Response:
        body: dict[str, Any] = await req.json()
        url = str(body.get("url") or "").strip()
        info = await orchestrator.extract_media_info(url)
        return web.json_response({"ok": True, "media": info.to_dict()})

    async def create_download(req: web.Request) -> web.Response:
        body: dict[str, Any] = await req.json()
        item = await orchestrator.add_download(
            url=str(body.get("url") or ""),
            filename=body.get("filename"),
            category=body.get("category"),
            custom_dir=body.get("custom_dir"),
            connections=body.get("connections"),
            queue_id=str(body.get("queue_id") or "main"),
            start_immediately=bool(body.get("start_immediately", True)),
            is_media=bool(body.get("is_media", False)),
            format_id=body.get("format_id"),
            headers=body.get("headers") if isinstance(body.get("headers"), dict) else None,
            checksum_sha256=body.get("checksum_sha256"),
            scheduled_at=body.get("scheduled_at"),
        )
        return web.json_response({"ok": True, "download": item.to_dict()}, status=201)

    async def pause_download(req: web.Request) -> web.Response:
        dl_id = req.match_info["id"]
        item = await orchestrator.pause_download(dl_id)
        return web.json_response({"ok": True, "download": item.to_dict()})

    async def resume_download(req: web.Request) -> web.Response:
        dl_id = req.match_info["id"]
        item = await orchestrator.resume_download(dl_id)
        return web.json_response({"ok": True, "download": item.to_dict()})

    async def retry_download(req: web.Request) -> web.Response:
        dl_id = req.match_info["id"]
        item = await orchestrator.retry_download(dl_id)
        return web.json_response({"ok": True, "download": item.to_dict()})

    async def refresh_download_url(req: web.Request) -> web.Response:
        dl_id = req.match_info["id"]
        body: dict[str, Any] = await req.json()
        new_url = str(body.get("url") or "")
        headers = body.get("headers") if isinstance(body.get("headers"), dict) else None
        item = await orchestrator.refresh_expired_url(dl_id, new_url=new_url, new_headers=headers)
        return web.json_response({"ok": True, "download": item.to_dict()})

    async def delete_download(req: web.Request) -> web.Response:
        dl_id = req.match_info["id"]
        delete_file = req.query.get("delete_file", "false").lower() == "true"
        removed = await orchestrator.delete_download(dl_id, delete_file=delete_file)
        return web.json_response({"ok": True, "deleted": removed})

    async def pause_all(_req: web.Request) -> web.Response:
        await orchestrator.pause_all()
        return web.json_response({"ok": True})

    async def resume_all(_req: web.Request) -> web.Response:
        await orchestrator.resume_all()
        return web.json_response({"ok": True})

    async def clear_completed(_req: web.Request) -> web.Response:
        completed = [d for d in db.list_downloads() if d.status == "completed"]
        for d in completed:
            await orchestrator.delete_download(d.id, delete_file=False)
        return web.json_response({"ok": True, "cleared": len(completed)})

    # -------------------- Queues --------------------

    async def list_queues(_req: web.Request) -> web.Response:
        queues = [q.to_dict() for q in orchestrator.queue_manager.list_queues()]
        return web.json_response({"ok": True, "queues": queues})

    async def create_queue(req: web.Request) -> web.Response:
        body: dict[str, Any] = await req.json()
        q = orchestrator.queue_manager.create_queue(
            name=str(body.get("name") or "New Queue"),
            max_concurrent=int(body.get("max_concurrent", 3)),
            is_active=bool(body.get("is_active", True)),
            auto_start=bool(body.get("auto_start", True)),
            speed_limit_kbps=int(body.get("speed_limit_kbps", 0)),
        )
        return web.json_response({"ok": True, "queue": q.to_dict()}, status=201)

    async def update_queue(req: web.Request) -> web.Response:
        q_id = req.match_info["id"]
        body: dict[str, Any] = await req.json()
        q = orchestrator.queue_manager.update_queue(
            queue_id=q_id,
            name=body.get("name"),
            max_concurrent=body.get("max_concurrent"),
            is_active=body.get("is_active"),
            auto_start=body.get("auto_start"),
            speed_limit_kbps=body.get("speed_limit_kbps"),
        )
        return web.json_response({"ok": True, "queue": q.to_dict()})

    async def delete_queue(req: web.Request) -> web.Response:
        q_id = req.match_info["id"]
        deleted = orchestrator.queue_manager.delete_queue(q_id)
        return web.json_response({"ok": True, "deleted": deleted})

    async def start_queue(req: web.Request) -> web.Response:
        q_id = req.match_info["id"]
        q = await orchestrator.queue_manager.start_queue(q_id)
        return web.json_response({"ok": True, "queue": q.to_dict()})

    async def stop_queue(req: web.Request) -> web.Response:
        q_id = req.match_info["id"]
        q = await orchestrator.queue_manager.stop_queue(q_id)
        return web.json_response({"ok": True, "queue": q.to_dict()})

    async def reorder_queue(req: web.Request) -> web.Response:
        q_id = req.match_info["id"]
        body: dict[str, Any] = await req.json()
        ordered_ids = body.get("download_ids") or []
        items = orchestrator.queue_manager.reorder_items(q_id, ordered_ids)
        return web.json_response({"ok": True, "downloads": [i.to_dict() for i in items]})

    # -------------------- Scheduler --------------------

    async def list_schedules(_req: web.Request) -> web.Response:
        schedules = [s.to_dict() for s in orchestrator.scheduler.list_schedules()]
        return web.json_response({"ok": True, "schedules": schedules})

    async def create_schedule(req: web.Request) -> web.Response:
        body: dict[str, Any] = await req.json()
        s = orchestrator.scheduler.create_schedule(
            name=str(body.get("name") or "Scheduled Task"),
            target_type=str(body.get("target_type") or "queue"),
            target_id=str(body.get("target_id") or "main"),
            start_time=str(body.get("start_time") or "00:00"),
            stop_time=body.get("stop_time"),
            days_of_week=body.get("days_of_week") or [],
            one_time_date=body.get("one_time_date"),
            enabled=bool(body.get("enabled", True)),
            post_action=str(body.get("post_action") or "none"),
        )
        return web.json_response({"ok": True, "schedule": s.to_dict()}, status=201)

    async def update_schedule(req: web.Request) -> web.Response:
        sched_id = req.match_info["id"]
        body: dict[str, Any] = await req.json()
        s = orchestrator.scheduler.update_schedule(sched_id, body)
        return web.json_response({"ok": True, "schedule": s.to_dict()})

    async def delete_schedule(req: web.Request) -> web.Response:
        sched_id = req.match_info["id"]
        deleted = orchestrator.scheduler.delete_schedule(sched_id)
        return web.json_response({"ok": True, "deleted": deleted})

    # -------------------- Settings & Browser Integration --------------------

    async def get_settings(_req: web.Request) -> web.Response:
        return web.json_response({"ok": True, "settings": db.get_settings().to_dict()})

    async def update_settings(req: web.Request) -> web.Response:
        body: dict[str, Any] = await req.json()
        updated = orchestrator.update_settings(body)
        return web.json_response({"ok": True, "settings": updated.to_dict()})

    async def get_browser_status(_req: web.Request) -> web.Response:
        return web.json_response({"ok": True, "browser": orchestrator.browser_manager.get_status()})

    async def register_browser_hosts(req: web.Request) -> web.Response:
        body: dict[str, Any] = await req.json() if req.can_read_body else {}
        chrome_ext_id = str(body.get("chrome_extension_id") or "").strip()
        brave_ext_id = str(body.get("brave_extension_id") or "").strip()
        kwargs: dict[str, str] = {}
        if chrome_ext_id:
            kwargs["chrome_ext_id"] = chrome_ext_id
        if brave_ext_id:
            kwargs["brave_ext_id"] = brave_ext_id
        status = orchestrator.browser_manager.register_native_hosts(**kwargs)
        return web.json_response({"ok": True, "browser": status})

    async def browser_intercept(req: web.Request) -> web.Response:
        body: dict[str, Any] = await req.json()
        settings = db.get_settings()
        if not settings.browser_integration_enabled:
            return web.json_response({"ok": False, "error": "Browser integration is disabled in settings."}, status=403)

        url = str(body.get("url") or "").strip()
        headers: dict[str, str] = {}
        if body.get("referrer"):
            headers["Referer"] = str(body["referrer"])
        if body.get("user_agent"):
            headers["User-Agent"] = str(body["user_agent"])
        if body.get("cookies"):
            headers["Cookie"] = str(body["cookies"])

        prompt_requested = bool(body.get("prompt_user", False))
        if (
            settings.confirm_browser_downloads
            and prompt_requested
            and not body.get("is_media", False)
            and ws_manager.client_count > 0
        ):
            await ws_manager.broadcast(
                "browser_download_prompt",
                {
                    "url": url,
                    "filename": body.get("filename"),
                    "category": body.get("category"),
                    "is_media": False,
                    "format_id": body.get("format_id"),
                    "headers": headers,
                },
            )
            return web.json_response({"ok": True, "prompted": True})

        item = await orchestrator.add_download(
            url=url,
            filename=body.get("filename"),
            category=body.get("category"),
            is_media=bool(body.get("is_media", False)),
            format_id=body.get("format_id"),
            headers=headers,
            start_immediately=True,
        )
        return web.json_response({"ok": True, "download": item.to_dict()})

    async def browser_extract_media(req: web.Request) -> web.Response:
        body: dict[str, Any] = await req.json()
        url = str(body.get("url") or "").strip()
        if not url:
            return web.json_response({"ok": False, "error": "URL is required"}, status=400)
        info = await orchestrator.extract_media_info(url)
        return web.json_response({"ok": True, "media_info": info.to_dict()})

    async def browser_get_config(_req: web.Request) -> web.Response:
        s = db.get_settings()
        return web.json_response(
            {
                "ok": True,
                "config": {
                    "browser_integration_enabled": s.browser_integration_enabled,
                    "show_floating_video_panel": s.show_floating_video_panel,
                    "excluded_domains": s.excluded_domains,
                },
            }
        )

    async def browser_update_config(req: web.Request) -> web.Response:
        body: dict[str, Any] = await req.json()
        patch: dict[str, Any] = {}
        for k in ("browser_integration_enabled", "show_floating_video_panel", "excluded_domains"):
            if k in body:
                patch[k] = body[k]
        updated = orchestrator.update_settings(patch)
        return web.json_response(
            {
                "ok": True,
                "config": {
                    "browser_integration_enabled": updated.browser_integration_enabled,
                    "show_floating_video_panel": updated.show_floating_video_panel,
                    "excluded_domains": updated.excluded_domains,
                },
            }
        )

    app.router.add_get("/api/health", health)
    app.router.add_get("/api/stats", get_stats)
    app.router.add_get("/ws", ws_manager.handle_ws)

    app.router.add_get("/api/downloads", list_downloads)
    app.router.add_post("/api/downloads", create_download)
    app.router.add_post("/api/downloads/probe", probe_url)
    app.router.add_post("/api/downloads/extract-media", extract_media)
    app.router.add_post("/api/downloads/pause-all", pause_all)
    app.router.add_post("/api/downloads/resume-all", resume_all)
    app.router.add_post("/api/downloads/clear-completed", clear_completed)
    app.router.add_get("/api/downloads/{id}", get_download)
    app.router.add_post("/api/downloads/{id}/pause", pause_download)
    app.router.add_post("/api/downloads/{id}/resume", resume_download)
    app.router.add_post("/api/downloads/{id}/retry", retry_download)
    app.router.add_post("/api/downloads/{id}/refresh-url", refresh_download_url)
    app.router.add_delete("/api/downloads/{id}", delete_download)

    app.router.add_get("/api/queues", list_queues)
    app.router.add_post("/api/queues", create_queue)
    app.router.add_patch("/api/queues/{id}", update_queue)
    app.router.add_delete("/api/queues/{id}", delete_queue)
    app.router.add_post("/api/queues/{id}/start", start_queue)
    app.router.add_post("/api/queues/{id}/stop", stop_queue)
    app.router.add_post("/api/queues/{id}/reorder", reorder_queue)

    app.router.add_get("/api/schedules", list_schedules)
    app.router.add_post("/api/schedules", create_schedule)
    app.router.add_patch("/api/schedules/{id}", update_schedule)
    app.router.add_delete("/api/schedules/{id}", delete_schedule)

    app.router.add_get("/api/settings", get_settings)
    app.router.add_patch("/api/settings", update_settings)

    app.router.add_get("/api/browser/status", get_browser_status)
    app.router.add_post("/api/browser/register", register_browser_hosts)
    app.router.add_post("/api/browser/intercept", browser_intercept)
    app.router.add_post("/api/browser/extract-media", browser_extract_media)
    app.router.add_get("/api/browser/config", browser_get_config)
    app.router.add_post("/api/browser/config", browser_update_config)

    return app
