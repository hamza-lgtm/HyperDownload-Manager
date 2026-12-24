"""aiohttp REST and WebSocket server exposing all backend capabilities."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from aiohttp import web

from backend.api.auth import create_cors_and_auth_middleware
from backend.api.mobile_auth import ALL_MOBILE_SCOPES, MobileAuthManager
from backend.api.security import (
    RateLimiter,
    is_path_within_roots,
    validate_external_url,
    validate_format_id,
)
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
AUTH_MANAGER_KEY = web.AppKey("auth_manager", MobileAuthManager)


def _get_auth_context(req: Any) -> dict[str, Any]:
    """Safely extract auth context from aiohttp Request or InMemoryRequest (stdio IPC)."""
    getter = getattr(req, "get", None)
    if callable(getter):
        ctx = getter("auth_context")
        if isinstance(ctx, dict):
            return ctx
    return {
        "mode": "admin",
        "device_id": None,
        "session_id": "admin",
        "scopes": list(ALL_MOBILE_SCOPES),
    }


def _is_mobile_request(req: Any) -> bool:
    return _get_auth_context(req).get("mode") == "mobile"


def _allowed_download_roots(db: Database) -> list[Path]:
    s = db.get_settings()
    roots: list[Path] = []
    if s.default_download_dir:
        roots.append(Path(s.default_download_dir))
    for cat_dir in (s.category_dirs or {}).values():
        if cat_dir:
            roots.append(Path(cat_dir))
    return roots


def create_app(
    db_path: Path,
    project_root: Path,
    data_dir: Path,
    api_token: str = "",
    stdio_ipc: bool = False,
    cors_origins: list[str] | None = None,
    tls_enabled: bool = False,
) -> web.Application:
    """Construct the aiohttp web.Application with routes, lifecycle hooks, and auth middleware."""
    ws_manager = WebSocketManager(stdio_active=stdio_ipc)
    db = Database(db_path=db_path)
    auth_manager = MobileAuthManager(db=db, data_dir=data_dir)
    rate_limiter = RateLimiter()
    orchestrator = DownloadOrchestrator(
        db=db,
        project_root=project_root,
        data_dir=data_dir,
        broadcaster=ws_manager.broadcast,
    )

    app = web.Application(
        middlewares=[
            create_cors_and_auth_middleware(
                expected_token=api_token,
                auth_manager=auth_manager,
                rate_limiter=rate_limiter,
                cors_origins=cors_origins,
            )
        ]
    )
    app[DB_KEY] = db
    app[ORCHESTRATOR_KEY] = orchestrator
    app[WS_MANAGER_KEY] = ws_manager
    app[AUTH_MANAGER_KEY] = auth_manager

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

    # -------------------- Mobile Auth & Sessions --------------------

    async def create_pairing_code(req: web.Request) -> web.Response:
        body: dict[str, Any] = await req.json() if req.can_read_body else {}
        scopes = body.get("scopes") if isinstance(body.get("scopes"), list) else None
        pairing = auth_manager.generate_pairing_code(scopes=scopes)
        return web.json_response({"ok": True, "pairing": pairing}, status=201)

    async def auth_pair(req: web.Request) -> web.Response:
        body: dict[str, Any] = await req.json()
        code = str(body.get("code") or "")
        device_name = str(body.get("device_name") or "Mobile Device")
        platform = str(body.get("platform") or "mobile")
        tokens = auth_manager.pair_with_code(code=code, device_name=device_name, platform=platform)
        return web.json_response({"ok": True, **tokens}, status=201)

    async def auth_login(req: web.Request) -> web.Response:
        body: dict[str, Any] = await req.json()
        provided_token = str(body.get("api_token") or "")
        device_name = str(body.get("device_name") or "Mobile Device")
        platform = str(body.get("platform") or "mobile")
        tokens = auth_manager.login_with_api_token(
            provided_token=provided_token,
            expected_token=api_token,
            device_name=device_name,
            platform=platform,
        )
        return web.json_response({"ok": True, **tokens}, status=201)

    async def auth_refresh(req: web.Request) -> web.Response:
        body: dict[str, Any] = await req.json()
        refresh_token = str(body.get("refresh_token") or "")
        tokens = auth_manager.refresh_tokens(refresh_token)
        return web.json_response({"ok": True, **tokens})

    async def auth_logout(req: web.Request) -> web.Response:
        ctx = _get_auth_context(req)
        session_id = ctx.get("session_id")
        if session_id and session_id != "admin":
            auth_manager.revoke_session(str(session_id))
        return web.json_response({"ok": True})

    async def auth_logout_all(_req: web.Request) -> web.Response:
        count = auth_manager.revoke_all_sessions()
        return web.json_response({"ok": True, "revoked_count": count})

    async def auth_ws_ticket(req: web.Request) -> web.Response:
        ctx = _get_auth_context(req)
        ticket_data = auth_manager.issue_ws_ticket(
            session_id=str(ctx.get("session_id") or "admin"),
            device_id=str(ctx.get("device_id") or "admin"),
        )
        return web.json_response({"ok": True, **ticket_data})

    async def auth_me(req: web.Request) -> web.Response:
        ctx = _get_auth_context(req)
        device_info = None
        if ctx.get("mode") == "mobile" and ctx.get("session_id"):
            sess = db.get_session(str(ctx["session_id"]))
            if sess:
                device_info = {
                    "id": sess["device_id"],
                    "name": sess["device_name"],
                    "platform": sess["platform"],
                    "scopes": sess["scopes"],
                    "created_at": sess["device_created_at"],
                    "last_seen_at": sess["last_used_at"],
                }
        return web.json_response(
            {
                "ok": True,
                "auth": {
                    "mode": ctx.get("mode", "admin"),
                    "device": device_info,
                    "session_id": ctx.get("session_id"),
                    "scopes": ctx.get("scopes", list(ALL_MOBILE_SCOPES)),
                    "tls_enabled": bool(tls_enabled),
                },
            }
        )

    async def auth_list_sessions(req: web.Request) -> web.Response:
        ctx = _get_auth_context(req)
        current_sid = str(ctx["session_id"]) if ctx.get("session_id") not in (None, "admin") else None
        sessions = auth_manager.list_sessions(current_session_id=current_sid)
        return web.json_response({"ok": True, "sessions": sessions})

    async def auth_revoke_session(req: web.Request) -> web.Response:
        session_id = req.match_info["id"]
        revoked = auth_manager.revoke_session(session_id)
        return web.json_response({"ok": True, "revoked": revoked})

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

    async def download_file_stream(req: web.Request) -> web.StreamResponse:
        dl_id = req.match_info["id"]
        item = orchestrator.get_download(dl_id)
        if not item:
            return web.json_response({"ok": False, "error": "Download not found"}, status=404)
        if item.status != "completed" or not item.destination:
            return web.json_response({"ok": False, "error": "File is not ready for download."}, status=409)

        file_path = Path(item.destination)
        allowed_roots = _allowed_download_roots(db)
        if not is_path_within_roots(file_path, allowed_roots):
            return web.json_response({"ok": False, "error": "Access to file path denied."}, status=403)
        if not file_path.exists() or not file_path.is_file():
            return web.json_response({"ok": False, "error": "File no longer exists on server."}, status=404)

        file_size = file_path.stat().st_size
        start = 0
        end = max(0, file_size - 1)
        status = 200
        safe_header_name = file_path.name.replace('"', "").replace("\r", "").replace("\n", "")
        headers: dict[str, str] = {
            "Accept-Ranges": "bytes",
            "Content-Type": item.mime_type or "application/octet-stream",
            "Content-Disposition": f'attachment; filename="{safe_header_name}"',
        }
        if item.checksum_sha256:
            headers["X-Checksum-SHA256"] = item.checksum_sha256

        range_hdr = req.headers.get("Range", "")
        if range_hdr.startswith("bytes=") and file_size > 0:
            spec = range_hdr[6:].split(",", 1)[0].strip()
            s_part, e_part = (spec.split("-", 1) + [""])[:2]
            try:
                start = int(s_part) if s_part else 0
                end = int(e_part) if e_part else file_size - 1
            except ValueError:
                return web.json_response({"ok": False, "error": "Invalid Range header."}, status=416)
            if start < 0 or end < start or start >= file_size:
                return web.Response(status=416, headers={"Content-Range": f"bytes */{file_size}"})
            end = min(end, file_size - 1)
            status = 206
            headers["Content-Range"] = f"bytes {start}-{end}/{file_size}"

        content_length = 0 if file_size == 0 else (end - start + 1)
        headers["Content-Length"] = str(content_length)

        resp = web.StreamResponse(status=status, headers=headers)
        await resp.prepare(req)
        if content_length == 0:
            await resp.write_eof()
            return resp

        chunk_size = 256 * 1024
        remaining = content_length
        with file_path.open("rb") as fh:
            fh.seek(start)
            while remaining > 0:
                data = fh.read(min(chunk_size, remaining))
                if not data:
                    break
                await resp.write(data)
                remaining -= len(data)
        await resp.write_eof()
        return resp

    async def probe_url(req: web.Request) -> web.Response:
        body: dict[str, Any] = await req.json()
        url = str(body.get("url") or "").strip()
        is_valid, reason = validate_external_url(url, allow_private_network=not _is_mobile_request(req))
        if not is_valid:
            return web.json_response({"ok": False, "error": reason or "Invalid URL"}, status=400)
        headers = body.get("headers") if isinstance(body.get("headers"), dict) else None
        result = await orchestrator.probe_url(url, headers=headers)
        return web.json_response({"ok": True, "probe": result})

    async def extract_media(req: web.Request) -> web.Response:
        body: dict[str, Any] = await req.json()
        url = str(body.get("url") or "").strip()
        is_valid, reason = validate_external_url(url, allow_private_network=not _is_mobile_request(req))
        if not is_valid:
            return web.json_response({"ok": False, "error": reason or "Invalid URL"}, status=400)
        info = await orchestrator.extract_media_info(url)
        return web.json_response({"ok": True, "media": info.to_dict()})

    async def create_download(req: web.Request) -> web.Response:
        body: dict[str, Any] = await req.json()
        url = str(body.get("url") or "")
        is_mobile = _is_mobile_request(req)
        is_valid, reason = validate_external_url(url, allow_private_network=not is_mobile)
        if not is_valid:
            return web.json_response({"ok": False, "error": reason or "Invalid URL"}, status=400)

        format_id = body.get("format_id")
        if format_id is not None and not validate_format_id(str(format_id)):
            return web.json_response({"ok": False, "error": "Invalid format_id."}, status=400)

        custom_dir = body.get("custom_dir")
        if is_mobile and custom_dir:
            if not is_path_within_roots(Path(str(custom_dir)), _allowed_download_roots(db)):
                return web.json_response(
                    {"ok": False, "error": "custom_dir must remain inside the configured download directory."},
                    status=400,
                )

        item = await orchestrator.add_download(
            url=url,
            filename=body.get("filename"),
            category=body.get("category"),
            custom_dir=custom_dir,
            connections=body.get("connections"),
            queue_id=str(body.get("queue_id") or "main"),
            start_immediately=bool(body.get("start_immediately", True)),
            is_media=bool(body.get("is_media", False)),
            format_id=format_id,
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
        is_valid, reason = validate_external_url(new_url, allow_private_network=not _is_mobile_request(req))
        if not is_valid:
            return web.json_response({"ok": False, "error": reason or "Invalid URL"}, status=400)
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

    app.router.add_post("/api/auth/pairing-code", create_pairing_code)
    app.router.add_post("/api/auth/pair", auth_pair)
    app.router.add_post("/api/auth/login", auth_login)
    app.router.add_post("/api/auth/refresh", auth_refresh)
    app.router.add_post("/api/auth/logout", auth_logout)
    app.router.add_post("/api/auth/logout-all", auth_logout_all)
    app.router.add_post("/api/auth/ws-ticket", auth_ws_ticket)
    app.router.add_get("/api/auth/me", auth_me)
    app.router.add_get("/api/auth/sessions", auth_list_sessions)
    app.router.add_delete("/api/auth/sessions/{id}", auth_revoke_session)

    app.router.add_get("/api/downloads", list_downloads)
    app.router.add_post("/api/downloads", create_download)
    app.router.add_post("/api/downloads/probe", probe_url)
    app.router.add_post("/api/downloads/extract-media", extract_media)
    app.router.add_post("/api/downloads/pause-all", pause_all)
    app.router.add_post("/api/downloads/resume-all", resume_all)
    app.router.add_post("/api/downloads/clear-completed", clear_completed)
    app.router.add_get("/api/downloads/{id}", get_download)
    app.router.add_get("/api/downloads/{id}/file", download_file_stream)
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
