"""Queue Manager supporting multiple named queues, sequential/concurrent limits, and item reordering."""

from __future__ import annotations

import uuid
from typing import Awaitable, Callable

from backend.core.models import DownloadItem, DownloadStatus, QueueConfig
from backend.database.db import Database
from backend.utils.logger import get_logger

logger = get_logger("queue_manager")


class QueueManager:
    """Manages multiple download queues, ordering, and concurrency constraints."""

    def __init__(
        self,
        db: Database,
        start_download_callback: Callable[[str], Awaitable[None]],
        pause_download_callback: Callable[[str], Awaitable[None]],
    ) -> None:
        self.db = db
        self._start_download = start_download_callback
        self._pause_download = pause_download_callback

    def list_queues(self) -> list[QueueConfig]:
        return self.db.list_queues()

    def get_queue(self, queue_id: str) -> QueueConfig | None:
        return self.db.get_queue(queue_id)

    def create_queue(
        self,
        name: str,
        max_concurrent: int = 3,
        is_active: bool = True,
        auto_start: bool = True,
        speed_limit_kbps: int = 0,
    ) -> QueueConfig:
        queue_id = f"q_{uuid.uuid4().hex[:8]}"
        q = QueueConfig(
            id=queue_id,
            name=name.strip() or "Custom Queue",
            max_concurrent=max(1, min(16, int(max_concurrent))),
            is_active=is_active,
            auto_start=auto_start,
            speed_limit_kbps=max(0, int(speed_limit_kbps)),
        )
        self.db.upsert_queue(q)
        return q

    def update_queue(
        self,
        queue_id: str,
        name: str | None = None,
        max_concurrent: int | None = None,
        is_active: bool | None = None,
        auto_start: bool | None = None,
        speed_limit_kbps: int | None = None,
    ) -> QueueConfig:
        q = self.db.get_queue(queue_id)
        if not q:
            raise ValueError(f"Queue '{queue_id}' not found.")
        if name is not None:
            q.name = name.strip() or q.name
        if max_concurrent is not None:
            q.max_concurrent = max(1, min(16, int(max_concurrent)))
        if is_active is not None:
            q.is_active = bool(is_active)
        if auto_start is not None:
            q.auto_start = bool(auto_start)
        if speed_limit_kbps is not None:
            q.speed_limit_kbps = max(0, int(speed_limit_kbps))
        self.db.upsert_queue(q)
        return q

    def delete_queue(self, queue_id: str) -> bool:
        return self.db.delete_queue(queue_id)

    def reorder_items(self, queue_id: str, ordered_download_ids: list[str]) -> list[DownloadItem]:
        """Update queue_order for items in a given queue."""
        all_items = self.db.list_downloads()
        item_map = {item.id: item for item in all_items}
        for order_idx, dl_id in enumerate(ordered_download_ids):
            item = item_map.get(dl_id)
            if item:
                item.queue_id = queue_id
                item.queue_order = order_idx
                self.db.upsert_download(item)
        return sorted(
            [i for i in self.db.list_downloads() if i.queue_id == queue_id],
            key=lambda x: (x.queue_order, x.created_at),
        )

    async def start_queue(self, queue_id: str) -> QueueConfig:
        """Activate a queue and immediately process its next eligible items."""
        q = self.update_queue(queue_id, is_active=True)
        await self.process_queues()
        return q

    async def stop_queue(self, queue_id: str) -> QueueConfig:
        """Deactivate a queue and pause all currently downloading items in it."""
        q = self.update_queue(queue_id, is_active=False)
        items = [
            i
            for i in self.db.list_downloads()
            if i.queue_id == queue_id
            and i.status in (DownloadStatus.DOWNLOADING.value, DownloadStatus.PROBING.value)
        ]
        for item in items:
            await self._pause_download(item.id)
        return q

    SLOW_DOWNLOAD_RATE_BYTES = 8 * 1024  # 8 KiB/s threshold (inspired by qBittorrent SlowTorrentsDownloadRate)
    MAX_SLOW_BYPASS_SLOTS = 2

    @classmethod
    def _is_slow_for_queueing(
        cls,
        item: DownloadItem,
        slow_download_ids: set[str] | None = None,
    ) -> bool:
        """Return True if an active download is stalled/slow and should not block queued items behind it."""
        if slow_download_ids and item.id in slow_download_ids:
            return True
        if (
            item.status == DownloadStatus.PROBING.value
            and item.mime_type == "application/x-bittorrent"
            and item.total_size <= 0
        ):
            return True
        if 0 < item.speed < cls.SLOW_DOWNLOAD_RATE_BYTES:
            return True
        return False

    async def process_queues(
        self,
        active_download_ids: set[str] | None = None,
        slow_download_ids: set[str] | None = None,
    ) -> None:
        """Inspect all active queues and start queued items up to per-queue and global concurrency limits."""
        settings = self.db.get_settings()
        global_max = max(1, settings.max_concurrent_downloads)
        downloads = self.db.list_downloads()

        currently_running = [
            d
            for d in downloads
            if d.status in (DownloadStatus.DOWNLOADING.value, DownloadStatus.PROBING.value)
            or (active_download_ids and d.id in active_download_ids)
        ]
        slow_global = min(
            self.MAX_SLOW_BYPASS_SLOTS,
            sum(1 for d in currently_running if self._is_slow_for_queueing(d, slow_download_ids)),
        )
        effective_global_running = max(0, len(currently_running) - slow_global)
        if effective_global_running >= global_max:
            return

        queues = {q.id: q for q in self.db.list_queues()}
        for q in queues.values():
            if not q.is_active:
                continue
            q_running_items = [d for d in currently_running if d.queue_id == q.id]
            q_slow = min(
                self.MAX_SLOW_BYPASS_SLOTS,
                sum(1 for d in q_running_items if self._is_slow_for_queueing(d, slow_download_ids)),
            )
            effective_q_running = max(0, len(q_running_items) - q_slow)
            q_slots = max(0, q.max_concurrent - effective_q_running)
            if q_slots <= 0:
                continue

            queued_items = [
                d
                for d in downloads
                if d.queue_id == q.id
                and d.status == DownloadStatus.QUEUED.value
                and (not active_download_ids or d.id not in active_download_ids)
            ]
            queued_items.sort(key=lambda d: (d.queue_order, d.created_at))

            for candidate in queued_items:
                if effective_global_running >= global_max or q_slots <= 0:
                    break
                effective_global_running += 1
                q_slots -= 1
                await self._start_download(candidate.id)

