"""Central Download Orchestrator coordinating HTTP engine, yt-dlp media extractor, queues, scheduler, and persistence."""

from __future__ import annotations

import asyncio
import shutil
import time
import uuid
from pathlib import Path
from typing import Any, Awaitable, Callable

from backend.browser.installer import BrowserIntegrationManager
from backend.core.models import (
    AppSettings,
    DownloadItem,
    DownloadStatus,
    MediaInfo,
    QueueConfig,
    ScheduleTask,
)
from backend.database.db import Database
from backend.engine.http_engine import HttpDownloadEngine, ProbeResult
from backend.engine.torrent_engine import TorrentDownloadEngine
from backend.media.extractor import MediaExtractor, is_likely_media_url
from backend.queue.queue_manager import QueueManager
from backend.scheduler.scheduler import DownloadScheduler
from backend.utils.logger import get_logger
from backend.utils.network import (
    SpeedLimiter,
    extract_filename_from_url_or_headers,
    infer_torrent_category,
    is_torrent_url,
    validate_url,
)
from backend.utils.organizer import FileOrganizer, sanitize_filename

logger = get_logger("orchestrator")

EventBroadcaster = Callable[[str, dict[str, Any]], Awaitable[None]]


class DownloadOrchestrator:
    """High-level coordinator for all download operations, queues, schedules, and browser events."""

    def __init__(
        self,
        db: Database,
        project_root: Path,
        data_dir: Path,
        broadcaster: EventBroadcaster | None = None,
    ) -> None:
        self.db = db
        self.project_root = Path(project_root)
        self.data_dir = Path(data_dir)
        self.broadcaster = broadcaster
        self._active_tasks: dict[str, asyncio.Task[None]] = {}
        self._live_items: dict[str, DownloadItem] = {}
        self._slow_since: dict[str, float] = {}
        self._slow_active_ids: set[str] = set()
        self._last_slow_queue_check: float = 0.0

        settings = self.db.get_settings()
        self.speed_limiter = SpeedLimiter(settings.speed_limit_kbps * 1024)

        self.http_engine = HttpDownloadEngine(
            db=self.db,
            settings_getter=self.db.get_settings,
            speed_limiter=self.speed_limiter,
            on_progress=self._on_download_progress,
        )
        self.media_extractor = MediaExtractor(
            db=self.db,
            settings_getter=self.db.get_settings,
            on_progress=self._on_download_progress,
        )
        self.torrent_engine = TorrentDownloadEngine(
            db=self.db,
            settings_getter=self.db.get_settings,
            on_progress=self._on_download_progress,
        )
        self.queue_manager = QueueManager(
            db=self.db,
            start_download_callback=self.start_download,
            pause_download_callback=self.pause_download,
        )
        self.scheduler = DownloadScheduler(
            db=self.db,
            on_trigger_start=self._on_schedule_start,
            on_trigger_stop=self._on_schedule_stop,
        )
        self.browser_manager = BrowserIntegrationManager(
            project_root=self.project_root,
            data_dir=self.data_dir,
        )

    async def initialize(self) -> None:
        """Recover interrupted downloads from previous session and start the background scheduler."""
        self.db.recover_interrupted_downloads()
        self.browser_manager.ensure_manifests()
        self.scheduler.start()
        await self.queue_manager.process_queues(set(self._active_tasks.keys()))

    async def shutdown(self) -> None:
        """Gracefully pause active downloads and stop background tasks."""
        await self.scheduler.stop()
        for dl_id in list(self._active_tasks.keys()):
            self.http_engine.request_pause(dl_id)
            self.media_extractor.request_pause(dl_id)
            self.torrent_engine.request_pause(dl_id)
        if self._active_tasks:
            await asyncio.gather(*self._active_tasks.values(), return_exceptions=True)
            self._active_tasks.clear()
        await self.http_engine.close()
        self.torrent_engine.shutdown()

    def _get_organizer(self) -> FileOrganizer:
        settings = self.db.get_settings()
        return FileOrganizer(
            base_download_dir=Path(settings.default_download_dir),
            category_rules=settings.category_rules,
            category_dirs=settings.category_dirs,
            organize_by_category=settings.auto_categorize,
        )

    async def probe_url(self, url: str, headers: dict[str, str] | None = None) -> dict[str, Any]:
        """Inspect a URL to determine whether it is a torrent/magnet, media stream, or direct HTTP file."""
        if not validate_url(url):
            raise ValueError("Invalid URL: only http://, https://, and magnet:? URLs are supported.")

        if is_torrent_url(url):
            info = await self.torrent_engine.probe_torrent(url)
            organizer = self._get_organizer()
            dest_path, category = organizer.resolve_destination_path(
                info["filename"],
                category=info.get("category"),
            )
            info["destination"] = str(dest_path)
            info["category"] = category
            info["media_info"] = None
            return info

        if is_likely_media_url(url):
            try:
                media_info = await self.media_extractor.extract_formats(url)
                organizer = self._get_organizer()
                filename = sanitize_filename(f"{media_info.title}.mp4")
                dest_path, category = organizer.resolve_destination_path(filename, category="Videos")
                return {
                    "is_media": True,
                    "url": url,
                    "filename": filename,
                    "category": category,
                    "destination": str(dest_path),
                    "total_size": 0,
                    "supports_range": True,
                    "media_info": media_info.to_dict(),
                }
            except Exception as exc:
                logger.warning("Media extraction probe fell back to HTTP probe for %s: %s", url, exc)

        probe: ProbeResult = await self.http_engine.probe_url(url, custom_headers=headers)
        organizer = self._get_organizer()
        dest_path, category = organizer.resolve_destination_path(
            probe.filename,
            mime_type=probe.mime_type,
        )
        return {
            "is_media": False,
            "url": probe.url,
            "filename": dest_path.name,
            "category": category,
            "destination": str(dest_path),
            "total_size": probe.total_size,
            "supports_range": probe.supports_range,
            "mime_type": probe.mime_type,
            "etag": probe.etag,
            "last_modified": probe.last_modified,
            "media_info": None,
        }

    async def extract_media_info(self, url: str) -> MediaInfo:
        if not validate_url(url):
            raise ValueError("Invalid URL: only http:// and https:// URLs are supported.")
        return await self.media_extractor.extract_formats(url)

    async def add_download(
        self,
        url: str,
        filename: str | None = None,
        category: str | None = None,
        custom_dir: str | None = None,
        connections: int | None = None,
        queue_id: str = "main",
        start_immediately: bool = True,
        is_media: bool = False,
        format_id: str | None = None,
        headers: dict[str, str] | None = None,
        checksum_sha256: str | None = None,
        scheduled_at: str | None = None,
    ) -> DownloadItem:
        """Create and persist a new download item, then start or enqueue it."""
        if not validate_url(url):
            raise ValueError("Invalid URL: only http://, https://, and magnet:? URLs are supported.")

        settings = self.db.get_settings()
        organizer = self._get_organizer()
        is_torrent = is_torrent_url(url)

        if is_torrent:
            is_media = False
            if not filename:
                filename = extract_filename_from_url_or_headers(url, headers)
            category = category or infer_torrent_category(filename)
        elif is_media or is_likely_media_url(url):
            is_media = True
            if not filename:
                try:
                    info = await self.media_extractor.extract_formats(url)
                    ext = "m4a" if (format_id and "audio" in format_id) else "mp4"
                    filename = sanitize_filename(f"{info.title}.{ext}")
                except Exception:
                    filename = extract_filename_from_url_or_headers(url, headers)
                    if not Path(filename).suffix:
                        filename = f"{filename}.mp4"
            category = category or ("Music" if (format_id and "audio" in format_id) else "Videos")

        if not filename:
            filename = extract_filename_from_url_or_headers(url, headers)

        dest_path, resolved_category = organizer.resolve_destination_path(
            filename=filename,
            category=category,
            custom_dir=custom_dir,
        )

        existing_downloads = self.db.list_downloads()
        reserved_destinations = {
            Path(d.destination)
            for d in existing_downloads
            if d.destination and d.status in (
                DownloadStatus.DOWNLOADING.value,
                DownloadStatus.PROBING.value,
                DownloadStatus.QUEUED.value,
                DownloadStatus.ASSEMBLING.value,
            )
        }
        if dest_path in reserved_destinations:
            stem = dest_path.stem
            suffix = dest_path.suffix
            parent = dest_path.parent
            counter = 1
            while True:
                candidate = parent / f"{stem} ({counter}){suffix}"
                if candidate not in reserved_destinations and not organizer._has_existing_or_partial(candidate):
                    dest_path = candidate
                    break
                counter += 1

        existing_in_queue = [d for d in existing_downloads if d.queue_id == queue_id]
        next_order = (max((d.queue_order for d in existing_in_queue), default=-1) + 1)

        initial_status = (
            DownloadStatus.SCHEDULED.value
            if scheduled_at
            else (DownloadStatus.QUEUED.value if start_immediately else DownloadStatus.PAUSED.value)
        )

        item = DownloadItem(
            id=f"dl_{uuid.uuid4().hex[:10]}",
            url=url.strip(),
            filename=dest_path.name,
            category=resolved_category,
            destination=str(dest_path),
            connections=max(1, min(32, int(connections or settings.max_connections_per_download))),
            supports_range=is_torrent,
            mime_type="application/x-bittorrent" if is_torrent else None,
            queue_id=queue_id,
            queue_order=next_order,
            max_retries=settings.max_retries,
            retry_delay=settings.retry_delay_seconds,
            status=initial_status,
            is_media=is_media,
            format_id=format_id or ("best" if is_media else None),
            headers=headers or {},
            checksum_sha256=checksum_sha256.strip() if checksum_sha256 else None,
            scheduled_at=scheduled_at,
        )
        self.db.upsert_download(item)

        if scheduled_at:
            self.scheduler.create_schedule(
                name=f"Scheduled: {item.filename}",
                target_type="download",
                target_id=item.id,
                start_time=scheduled_at,
                enabled=True,
            )

        await self._broadcast("download_added", item.to_dict())

        if start_immediately and not scheduled_at:
            await self.start_download(item.id)

        return self.db.get_download(item.id) or item

    def list_downloads(self) -> list[DownloadItem]:
        """Return all downloads with live in-memory speed, ETA, progress, and segment states overlaid for active transfers."""
        db_items = self.db.list_downloads()
        if not self._live_items:
            return db_items
        return [self._live_items.get(d.id, d) for d in db_items]

    def get_download(self, download_id: str) -> DownloadItem | None:
        """Return a download item, preferring live in-memory state when the download is actively running."""
        if download_id in self._live_items:
            return self._live_items[download_id]
        return self.db.get_download(download_id)

    def get_current_total_speed(self) -> float:
        """Return the real-time aggregate transfer speed across all active downloads."""
        return sum(
            d.speed
            for d in self._live_items.values()
            if d.status == DownloadStatus.DOWNLOADING.value
        )

    async def start_download(self, download_id: str) -> DownloadItem:
        """Start or resume a specific download item asynchronously."""
        item = self.db.get_download(download_id)
        if not item:
            raise ValueError(f"Download '{download_id}' not found.")

        if download_id in self._active_tasks and not self._active_tasks[download_id].done():
            return self._live_items.get(download_id, item)

        if item.status == DownloadStatus.COMPLETED.value:
            return item

        item.status = DownloadStatus.PROBING.value if not item.is_media else DownloadStatus.DOWNLOADING.value
        item.error_message = None
        self.db.upsert_download(item)
        self._live_items[download_id] = item
        await self._broadcast("download_updated", item.to_dict())

        task = asyncio.create_task(self._run_download_lifecycle(item))
        self._active_tasks[download_id] = task
        return item

    async def _run_download_lifecycle(self, item: DownloadItem) -> None:
        try:
            if is_torrent_url(item.url) or item.mime_type == "application/x-bittorrent":
                updated = await self.torrent_engine.execute_download(item)
            elif item.is_media:
                updated = await self.media_extractor.execute_media_download(item)
            else:
                updated = await self.http_engine.execute_download(item)

            self._live_items[item.id] = updated
            if updated.status == DownloadStatus.COMPLETED.value:
                await self._broadcast("download_completed", updated.to_dict())
            elif updated.status in (DownloadStatus.FAILED.value, DownloadStatus.EXPIRED_URL.value):
                await self._broadcast("download_failed", updated.to_dict())
            else:
                await self._broadcast("download_updated", updated.to_dict())
        finally:
            self._active_tasks.pop(item.id, None)
            self._live_items.pop(item.id, None)
            self._slow_since.pop(item.id, None)
            self._slow_active_ids.discard(item.id)
            await self.queue_manager.process_queues(
                set(self._active_tasks.keys()),
                self._slow_active_ids,
            )

    async def pause_download(self, download_id: str) -> DownloadItem:
        item = self.db.get_download(download_id)
        if not item:
            raise ValueError(f"Download '{download_id}' not found.")

        if download_id in self._active_tasks:
            self.http_engine.request_pause(download_id)
            self.media_extractor.request_pause(download_id)
            self.torrent_engine.request_pause(download_id)
            await asyncio.gather(self._active_tasks[download_id], return_exceptions=True)
        else:
            item.status = DownloadStatus.PAUSED.value
            item.speed = 0.0
            item.eta = None
            self.db.upsert_download(item)
            await self._broadcast("download_updated", item.to_dict())

        return self.db.get_download(download_id) or item

    async def resume_download(self, download_id: str) -> DownloadItem:
        return await self.start_download(download_id)

    async def retry_download(self, download_id: str) -> DownloadItem:
        item = self.db.get_download(download_id)
        if not item:
            raise ValueError(f"Download '{download_id}' not found.")
        item.retry_count = 0
        item.error_message = None
        item.status = DownloadStatus.QUEUED.value
        self.db.upsert_download(item)
        return await self.start_download(download_id)

    async def refresh_expired_url(
        self,
        download_id: str,
        new_url: str,
        new_headers: dict[str, str] | None = None,
    ) -> DownloadItem:
        """Update the URL/session headers of an interrupted or expired download and resume without losing parts."""
        if not validate_url(new_url):
            raise ValueError("Invalid replacement URL.")
        item = self.db.get_download(download_id)
        if not item:
            raise ValueError(f"Download '{download_id}' not found.")

        item.url = new_url.strip()
        if new_headers:
            item.headers.update(new_headers)
        item.error_message = None
        item.status = DownloadStatus.PAUSED.value
        self.db.upsert_download(item)
        return await self.start_download(download_id)

    async def delete_download(self, download_id: str, delete_file: bool = False) -> bool:
        item = self.db.get_download(download_id)
        if not item:
            return False

        if download_id in self._active_tasks:
            self.http_engine.request_cancel(download_id)
            self.media_extractor.request_cancel(download_id)
            self.torrent_engine.request_cancel(download_id)
            await asyncio.gather(self._active_tasks[download_id], return_exceptions=True)

        settings = self.db.get_settings()
        parts_dir = Path(settings.temp_dir) / download_id
        shutil.rmtree(parts_dir, ignore_errors=True)

        if delete_file and item.destination:
            try:
                dest_target = Path(item.destination)
                if dest_target.is_dir():
                    shutil.rmtree(dest_target, ignore_errors=True)
                else:
                    dest_target.unlink(missing_ok=True)
            except OSError as exc:
                logger.warning("Could not delete output file %s: %s", item.destination, exc)

        removed = self.db.delete_download(download_id)
        self._live_items.pop(download_id, None)
        self._slow_since.pop(download_id, None)
        self._slow_active_ids.discard(download_id)
        await self._broadcast("download_deleted", {"id": download_id})
        return removed

    async def pause_all(self) -> None:
        items = self.db.list_downloads()
        for item in items:
            if item.status in (
                DownloadStatus.DOWNLOADING.value,
                DownloadStatus.PROBING.value,
                DownloadStatus.QUEUED.value,
            ):
                await self.pause_download(item.id)

    async def resume_all(self) -> None:
        items = self.db.list_downloads()
        for item in items:
            if item.status in (DownloadStatus.PAUSED.value, DownloadStatus.FAILED.value):
                item.status = DownloadStatus.QUEUED.value
                self.db.upsert_download(item)
        await self.queue_manager.process_queues(set(self._active_tasks.keys()))

    def update_settings(self, payload: dict[str, Any]) -> AppSettings:
        current = self.db.get_settings().to_dict()
        current.update(payload)
        updated = AppSettings.from_dict(current)
        self.db.save_settings(updated)
        self.speed_limiter.set_limit(updated.speed_limit_kbps * 1024)
        self.torrent_engine.update_speed_limit(updated.speed_limit_kbps * 1024)
        return updated

    async def _on_download_progress(self, item: DownloadItem) -> None:
        self._live_items[item.id] = item
        await self._broadcast("download_progress", item.to_dict())
        now = time.monotonic()
        if item.status == DownloadStatus.DOWNLOADING.value and (
            0 < item.speed < self.queue_manager.SLOW_DOWNLOAD_RATE_BYTES
        ):
            since = self._slow_since.setdefault(item.id, now)
            if (now - since) >= 3.0 and item.id not in self._slow_active_ids:
                self._slow_active_ids.add(item.id)
                if (now - self._last_slow_queue_check) >= 2.0:
                    self._last_slow_queue_check = now
                    await self.queue_manager.process_queues(
                        set(self._active_tasks.keys()),
                        self._slow_active_ids,
                    )
        elif item.speed >= self.queue_manager.SLOW_DOWNLOAD_RATE_BYTES:
            self._slow_since.pop(item.id, None)
            self._slow_active_ids.discard(item.id)

    async def _on_schedule_start(self, target_type: str, target_id: str) -> None:
        if target_type == "queue":
            q: QueueConfig = await self.queue_manager.start_queue(target_id)
            await self._broadcast("queue_updated", q.to_dict())
        elif target_type == "download":
            await self.start_download(target_id)

    async def _on_schedule_stop(self, target_type: str, target_id: str, post_action: str) -> None:
        if target_type == "queue":
            q: QueueConfig = await self.queue_manager.stop_queue(target_id)
            await self._broadcast("queue_updated", q.to_dict())
        elif target_type == "download":
            await self.pause_download(target_id)

        if post_action == "pause_all":
            await self.pause_all()
        elif post_action == "exit_app":
            await self._broadcast("scheduler_post_action", {"action": "exit_app"})

    async def _broadcast(self, event_type: str, data: dict[str, Any]) -> None:
        if self.broadcaster is not None:
            try:
                await self.broadcaster(event_type, data)
            except Exception as exc:
                logger.debug("Broadcaster error for %s: %s", event_type, exc)

