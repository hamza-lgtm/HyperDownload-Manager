"""Domain models and data structures for the download manager backend."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from enum import Enum
from pathlib import Path
from typing import Any

from backend.utils.organizer import DEFAULT_CATEGORY_RULES


def utc_now_iso() -> str:
    """Return current UTC timestamp in ISO-8601 format."""
    return datetime.now(tz=timezone.utc).isoformat()


class DownloadStatus(str, Enum):
    QUEUED = "queued"
    PROBING = "probing"
    DOWNLOADING = "downloading"
    PAUSED = "paused"
    ASSEMBLING = "assembling"
    COMPLETED = "completed"
    FAILED = "failed"
    EXPIRED_URL = "expired_url"
    SCHEDULED = "scheduled"
    CANCELLED = "cancelled"


class SegmentStatus(str, Enum):
    PENDING = "pending"
    DOWNLOADING = "downloading"
    PAUSED = "paused"
    COMPLETED = "completed"
    FAILED = "failed"


@dataclass
class SegmentState:
    download_id: str
    index: int
    start_byte: int
    end_byte: int  # Inclusive; -1 if unknown total size (single stream)
    downloaded_bytes: int = 0
    status: str = SegmentStatus.PENDING.value
    temp_path: str = ""
    speed: float = 0.0

    @property
    def total_bytes(self) -> int:
        if self.end_byte < 0:
            return 0
        return max(0, self.end_byte - self.start_byte + 1)

    @property
    def remaining_bytes(self) -> int:
        if self.end_byte < 0:
            return 0
        return max(0, self.total_bytes - self.downloaded_bytes)

    def to_dict(self) -> dict[str, Any]:
        return {
            "download_id": self.download_id,
            "index": self.index,
            "start_byte": self.start_byte,
            "end_byte": self.end_byte,
            "downloaded_bytes": self.downloaded_bytes,
            "total_bytes": self.total_bytes,
            "remaining_bytes": self.remaining_bytes,
            "status": self.status,
            "temp_path": self.temp_path,
            "speed": round(self.speed, 2),
        }


@dataclass
class DownloadItem:
    id: str
    url: str
    filename: str
    category: str = "Other"
    destination: str = ""
    total_size: int = 0
    downloaded_size: int = 0
    status: str = DownloadStatus.QUEUED.value
    speed: float = 0.0
    eta: int | None = None
    connections: int = 8
    supports_range: bool = False
    etag: str | None = None
    last_modified: str | None = None
    mime_type: str | None = None
    queue_id: str = "main"
    queue_order: int = 0
    retry_count: int = 0
    max_retries: int = 5
    retry_delay: int = 3
    error_message: str | None = None
    is_media: bool = False
    format_id: str | None = None
    headers: dict[str, str] = field(default_factory=dict)
    checksum_sha256: str | None = None
    scheduled_at: str | None = None
    created_at: str = field(default_factory=utc_now_iso)
    updated_at: str = field(default_factory=utc_now_iso)
    completed_at: str | None = None
    segments: list[SegmentState] = field(default_factory=list)

    @property
    def progress(self) -> float:
        if self.status == DownloadStatus.COMPLETED.value:
            return 100.0
        if self.total_size <= 0:
            return 0.0
        return round(min(100.0, (self.downloaded_size / self.total_size) * 100.0), 2)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "url": self.url,
            "filename": self.filename,
            "category": self.category,
            "destination": self.destination,
            "total_size": self.total_size,
            "downloaded_size": self.downloaded_size,
            "progress": self.progress,
            "status": self.status,
            "speed": round(self.speed, 2),
            "eta": self.eta,
            "connections": self.connections,
            "supports_range": self.supports_range,
            "etag": self.etag,
            "last_modified": self.last_modified,
            "mime_type": self.mime_type,
            "queue_id": self.queue_id,
            "queue_order": self.queue_order,
            "retry_count": self.retry_count,
            "max_retries": self.max_retries,
            "retry_delay": self.retry_delay,
            "error_message": self.error_message,
            "is_media": self.is_media,
            "format_id": self.format_id,
            "headers": self.headers,
            "checksum_sha256": self.checksum_sha256,
            "scheduled_at": self.scheduled_at,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "completed_at": self.completed_at,
            "segments": [s.to_dict() for s in self.segments],
        }


@dataclass
class QueueConfig:
    id: str
    name: str
    max_concurrent: int = 3
    is_active: bool = True
    auto_start: bool = True
    speed_limit_kbps: int = 0
    created_at: str = field(default_factory=utc_now_iso)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class ScheduleTask:
    id: str
    name: str
    target_type: str  # "queue" or "download"
    target_id: str
    start_time: str  # "HH:MM" or ISO datetime
    stop_time: str | None = None  # Optional "HH:MM" window stop
    days_of_week: list[int] = field(default_factory=list)  # 0=Mon .. 6=Sun; empty = one-time or daily
    one_time_date: str | None = None  # "YYYY-MM-DD"
    enabled: bool = True
    post_action: str = "none"  # "none" | "pause_all" | "exit_app"
    last_triggered_at: str | None = None
    created_at: str = field(default_factory=utc_now_iso)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class MediaFormatItem:
    format_id: str
    ext: str
    resolution: str
    fps: float | None = None
    vcodec: str = "none"
    acodec: str = "none"
    filesize: int | None = None
    tbr: float | None = None
    format_note: str = ""
    stream_type: str = "combined"  # "combined", "video_only", "audio_only"

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class MediaInfo:
    url: str
    title: str
    extractor: str
    duration: int | None = None
    thumbnail: str | None = None
    uploader: str | None = None
    webpage_url: str | None = None
    is_direct_media: bool = False
    formats: list[MediaFormatItem] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "url": self.url,
            "title": self.title,
            "extractor": self.extractor,
            "duration": self.duration,
            "thumbnail": self.thumbnail,
            "uploader": self.uploader,
            "webpage_url": self.webpage_url,
            "is_direct_media": self.is_direct_media,
            "formats": [f.to_dict() for f in self.formats],
        }


@dataclass
class AppSettings:
    default_download_dir: str = str(Path.home() / "Downloads" / "HyperDownload")
    temp_dir: str = str(Path.home() / "Downloads" / "HyperDownload" / ".parts")
    max_connections_per_download: int = 8
    max_concurrent_downloads: int = 3
    speed_limit_kbps: int = 0
    max_retries: int = 5
    retry_delay_seconds: int = 3
    min_segment_size_kb: int = 512
    dynamic_segmentation: bool = True
    auto_categorize: bool = True
    clipboard_monitoring: bool = True
    browser_integration_enabled: bool = True
    confirm_browser_downloads: bool = True
    show_floating_video_panel: bool = True
    excluded_domains: list[str] = field(default_factory=list)
    user_agent: str = field(
        default_factory=lambda: (
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"
            if __import__("sys").platform == "darwin"
            else "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"
        )
    )
    proxy_url: str = ""
    category_rules: dict[str, list[str]] = field(
        default_factory=lambda: {k: list(v) for k, v in DEFAULT_CATEGORY_RULES.items()}
    )
    category_dirs: dict[str, str] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> AppSettings:
        defaults = cls()
        kwargs: dict[str, Any] = {}
        for k in asdict(defaults):
            if k in data and data[k] is not None:
                kwargs[k] = data[k]
        return cls(**kwargs)

