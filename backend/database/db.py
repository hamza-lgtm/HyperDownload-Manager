"""Thread-safe SQLite database engine with WAL journaling and full state recovery."""

from __future__ import annotations

import json
import sqlite3
import threading
from pathlib import Path
from typing import Any

from backend.core.models import (
    AppSettings,
    DownloadItem,
    DownloadStatus,
    QueueConfig,
    ScheduleTask,
    SegmentState,
    utc_now_iso,
)
from backend.utils.logger import get_logger

logger = get_logger("database")


class Database:
    """SQLite persistence store for downloads, segments, queues, schedules, and settings."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._initialize_schema()

    def _initialize_schema(self) -> None:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("PRAGMA journal_mode=WAL;")
            cur.execute("PRAGMA synchronous=NORMAL;")
            cur.execute("PRAGMA temp_store=MEMORY;")
            cur.execute("PRAGMA mmap_size=67108864;")
            cur.execute("PRAGMA cache_size=-16000;")
            cur.execute("PRAGMA busy_timeout=5000;")
            cur.execute("PRAGMA foreign_keys=ON;")

            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS downloads (
                    id TEXT PRIMARY KEY,
                    url TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    category TEXT NOT NULL DEFAULT 'Other',
                    destination TEXT NOT NULL,
                    total_size INTEGER NOT NULL DEFAULT 0,
                    downloaded_size INTEGER NOT NULL DEFAULT 0,
                    status TEXT NOT NULL DEFAULT 'queued',
                    connections INTEGER NOT NULL DEFAULT 8,
                    supports_range INTEGER NOT NULL DEFAULT 0,
                    etag TEXT,
                    last_modified TEXT,
                    mime_type TEXT,
                    queue_id TEXT NOT NULL DEFAULT 'main',
                    queue_order INTEGER NOT NULL DEFAULT 0,
                    retry_count INTEGER NOT NULL DEFAULT 0,
                    max_retries INTEGER NOT NULL DEFAULT 5,
                    retry_delay INTEGER NOT NULL DEFAULT 3,
                    error_message TEXT,
                    is_media INTEGER NOT NULL DEFAULT 0,
                    format_id TEXT,
                    headers_json TEXT NOT NULL DEFAULT '{}',
                    checksum_sha256 TEXT,
                    scheduled_at TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    completed_at TEXT
                );
                """
            )

            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS segments (
                    download_id TEXT NOT NULL,
                    idx INTEGER NOT NULL,
                    start_byte INTEGER NOT NULL,
                    end_byte INTEGER NOT NULL,
                    downloaded_bytes INTEGER NOT NULL DEFAULT 0,
                    status TEXT NOT NULL DEFAULT 'pending',
                    temp_path TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (download_id, idx),
                    FOREIGN KEY (download_id) REFERENCES downloads(id) ON DELETE CASCADE
                );
                """
            )

            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS queues (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    max_concurrent INTEGER NOT NULL DEFAULT 3,
                    is_active INTEGER NOT NULL DEFAULT 1,
                    auto_start INTEGER NOT NULL DEFAULT 1,
                    speed_limit_kbps INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL
                );
                """
            )

            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS schedules (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    target_type TEXT NOT NULL,
                    target_id TEXT NOT NULL,
                    start_time TEXT NOT NULL,
                    stop_time TEXT,
                    days_of_week_json TEXT NOT NULL DEFAULT '[]',
                    one_time_date TEXT,
                    enabled INTEGER NOT NULL DEFAULT 1,
                    post_action TEXT NOT NULL DEFAULT 'none',
                    last_triggered_at TEXT,
                    created_at TEXT NOT NULL
                );
                """
            )

            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value_json TEXT NOT NULL
                );
                """
            )

            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS mobile_devices (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    platform TEXT NOT NULL,
                    scopes_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    last_seen_at TEXT NOT NULL
                );
                """
            )

            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS mobile_sessions (
                    id TEXT PRIMARY KEY,
                    device_id TEXT NOT NULL,
                    family_id TEXT NOT NULL,
                    refresh_token_hash TEXT NOT NULL,
                    expires_at TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    last_used_at TEXT NOT NULL,
                    revoked_at TEXT,
                    FOREIGN KEY (device_id) REFERENCES mobile_devices(id) ON DELETE CASCADE
                );
                """
            )

            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS rotated_refresh_tokens (
                    token_hash TEXT PRIMARY KEY,
                    session_id TEXT NOT NULL,
                    family_id TEXT NOT NULL,
                    rotated_at TEXT NOT NULL
                );
                """
            )

            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS pairing_codes (
                    code_hash TEXT PRIMARY KEY,
                    scopes_json TEXT NOT NULL,
                    expires_at TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    used_at TEXT
                );
                """
            )

            self._conn.commit()
            self._seed_default_queues()

    def _seed_default_queues(self) -> None:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("SELECT COUNT(*) as cnt FROM queues")
            row = cur.fetchone()
            if row and row["cnt"] == 0:
                now = utc_now_iso()
                defaults = [
                    ("main", "Main Download Queue", 3, 1, 1, 0, now),
                    ("media", "Media & Video Queue", 2, 1, 1, 0, now),
                    ("batch", "Background / Night Queue", 1, 0, 0, 0, now),
                ]
                cur.executemany(
                    """
                    INSERT INTO queues (id, name, max_concurrent, is_active, auto_start, speed_limit_kbps, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    defaults,
                )
                self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # -------------------- Settings --------------------

    def get_settings(self) -> AppSettings:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("SELECT value_json FROM settings WHERE key = 'app_settings'")
            row = cur.fetchone()
            if not row:
                settings = AppSettings()
                self.save_settings(settings)
                return settings
            try:
                data = json.loads(row["value_json"])
                return AppSettings.from_dict(data)
            except Exception as exc:
                logger.warning("Failed to parse saved settings, using defaults: %s", exc)
                return AppSettings()

    def save_settings(self, settings: AppSettings) -> None:
        with self._lock:
            payload = json.dumps(settings.to_dict())
            self._conn.execute(
                """
                INSERT INTO settings (key, value_json)
                VALUES ('app_settings', ?)
                ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
                """,
                (payload,),
            )
            self._conn.commit()

    # -------------------- Downloads & Segments --------------------

    def upsert_download(self, item: DownloadItem) -> None:
        item.updated_at = utc_now_iso()
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO downloads (
                    id, url, filename, category, destination, total_size, downloaded_size,
                    status, connections, supports_range, etag, last_modified, mime_type,
                    queue_id, queue_order, retry_count, max_retries, retry_delay,
                    error_message, is_media, format_id, headers_json, checksum_sha256,
                    scheduled_at, created_at, updated_at, completed_at
                ) VALUES (
                    ?, ?, ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?,
                    ?, ?, ?, ?
                )
                ON CONFLICT(id) DO UPDATE SET
                    url = excluded.url,
                    filename = excluded.filename,
                    category = excluded.category,
                    destination = excluded.destination,
                    total_size = excluded.total_size,
                    downloaded_size = excluded.downloaded_size,
                    status = excluded.status,
                    connections = excluded.connections,
                    supports_range = excluded.supports_range,
                    etag = excluded.etag,
                    last_modified = excluded.last_modified,
                    mime_type = excluded.mime_type,
                    queue_id = excluded.queue_id,
                    queue_order = excluded.queue_order,
                    retry_count = excluded.retry_count,
                    max_retries = excluded.max_retries,
                    retry_delay = excluded.retry_delay,
                    error_message = excluded.error_message,
                    is_media = excluded.is_media,
                    format_id = excluded.format_id,
                    headers_json = excluded.headers_json,
                    checksum_sha256 = excluded.checksum_sha256,
                    scheduled_at = excluded.scheduled_at,
                    updated_at = excluded.updated_at,
                    completed_at = excluded.completed_at
                """,
                (
                    item.id,
                    item.url,
                    item.filename,
                    item.category,
                    item.destination,
                    item.total_size,
                    item.downloaded_size,
                    item.status,
                    item.connections,
                    1 if item.supports_range else 0,
                    item.etag,
                    item.last_modified,
                    item.mime_type,
                    item.queue_id,
                    item.queue_order,
                    item.retry_count,
                    item.max_retries,
                    item.retry_delay,
                    item.error_message,
                    1 if item.is_media else 0,
                    item.format_id,
                    json.dumps(item.headers or {}),
                    item.checksum_sha256,
                    item.scheduled_at,
                    item.created_at,
                    item.updated_at,
                    item.completed_at,
                ),
            )
            if item.segments:
                self._save_segments_unlocked(item.id, item.segments)
            self._conn.commit()

    def save_segments(self, download_id: str, segments: list[SegmentState]) -> None:
        with self._lock:
            self._save_segments_unlocked(download_id, segments)
            self._conn.commit()

    def _save_segments_unlocked(self, download_id: str, segments: list[SegmentState]) -> None:
        if not segments:
            self._conn.execute("DELETE FROM segments WHERE download_id = ?", (download_id,))
            return
        max_idx = max(seg.index for seg in segments)
        self._conn.execute(
            "DELETE FROM segments WHERE download_id = ? AND idx > ?",
            (download_id, max_idx),
        )
        self._conn.executemany(
            """
            INSERT INTO segments (
                download_id, idx, start_byte, end_byte, downloaded_bytes, status, temp_path
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(download_id, idx) DO UPDATE SET
                start_byte = excluded.start_byte,
                end_byte = excluded.end_byte,
                downloaded_bytes = excluded.downloaded_bytes,
                status = excluded.status,
                temp_path = excluded.temp_path
            """,
            [
                (
                    download_id,
                    seg.index,
                    seg.start_byte,
                    seg.end_byte,
                    seg.downloaded_bytes,
                    seg.status,
                    seg.temp_path,
                )
                for seg in segments
            ],
        )

    def update_segment_progress(self, segment: SegmentState) -> None:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO segments (
                    download_id, idx, start_byte, end_byte, downloaded_bytes, status, temp_path
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(download_id, idx) DO UPDATE SET
                    start_byte = excluded.start_byte,
                    end_byte = excluded.end_byte,
                    downloaded_bytes = excluded.downloaded_bytes,
                    status = excluded.status,
                    temp_path = excluded.temp_path
                """,
                (
                    segment.download_id,
                    segment.index,
                    segment.start_byte,
                    segment.end_byte,
                    segment.downloaded_bytes,
                    segment.status,
                    segment.temp_path,
                ),
            )
            self._conn.commit()

    def get_download(self, download_id: str) -> DownloadItem | None:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("SELECT * FROM downloads WHERE id = ?", (download_id,))
            row = cur.fetchone()
            if not row:
                return None
            return self._row_to_download(row)

    def list_downloads(self) -> list[DownloadItem]:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("SELECT * FROM downloads ORDER BY created_at DESC")
            rows = cur.fetchall()
            return [self._row_to_download(r) for r in rows]

    def delete_download(self, download_id: str) -> bool:
        with self._lock:
            cur = self._conn.execute("DELETE FROM downloads WHERE id = ?", (download_id,))
            self._conn.commit()
            return cur.rowcount > 0

    def recover_interrupted_downloads(self) -> list[DownloadItem]:
        """Mark downloads that were mid-flight during a crash/restart as paused so they can resume cleanly."""
        with self._lock:
            now = utc_now_iso()
            self._conn.execute(
                """
                UPDATE downloads
                SET status = ?, updated_at = ?
                WHERE status IN (?, ?, ?)
                """,
                (
                    DownloadStatus.PAUSED.value,
                    now,
                    DownloadStatus.DOWNLOADING.value,
                    DownloadStatus.PROBING.value,
                    DownloadStatus.ASSEMBLING.value,
                ),
            )
            self._conn.execute(
                """
                UPDATE segments
                SET status = 'paused'
                WHERE status = 'downloading'
                """
            )
            self._conn.commit()
        return self.list_downloads()

    def _row_to_download(self, row: sqlite3.Row) -> DownloadItem:
        download_id = row["id"]
        cur = self._conn.cursor()
        cur.execute(
            "SELECT * FROM segments WHERE download_id = ? ORDER BY idx ASC",
            (download_id,),
        )
        seg_rows = cur.fetchall()
        segments = [
            SegmentState(
                download_id=sr["download_id"],
                index=sr["idx"],
                start_byte=sr["start_byte"],
                end_byte=sr["end_byte"],
                downloaded_bytes=sr["downloaded_bytes"],
                status=sr["status"],
                temp_path=sr["temp_path"],
            )
            for sr in seg_rows
        ]
        try:
            headers = json.loads(row["headers_json"] or "{}")
        except Exception:
            headers = {}

        return DownloadItem(
            id=download_id,
            url=row["url"],
            filename=row["filename"],
            category=row["category"],
            destination=row["destination"],
            total_size=row["total_size"],
            downloaded_size=row["downloaded_size"],
            status=row["status"],
            connections=row["connections"],
            supports_range=bool(row["supports_range"]),
            etag=row["etag"],
            last_modified=row["last_modified"],
            mime_type=row["mime_type"],
            queue_id=row["queue_id"],
            queue_order=row["queue_order"],
            retry_count=row["retry_count"],
            max_retries=row["max_retries"],
            retry_delay=row["retry_delay"],
            error_message=row["error_message"],
            is_media=bool(row["is_media"]),
            format_id=row["format_id"],
            headers=headers,
            checksum_sha256=row["checksum_sha256"],
            scheduled_at=row["scheduled_at"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            completed_at=row["completed_at"],
            segments=segments,
        )

    # -------------------- Queues --------------------

    def list_queues(self) -> list[QueueConfig]:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("SELECT * FROM queues ORDER BY created_at ASC")
            rows = cur.fetchall()
            return [
                QueueConfig(
                    id=r["id"],
                    name=r["name"],
                    max_concurrent=r["max_concurrent"],
                    is_active=bool(r["is_active"]),
                    auto_start=bool(r["auto_start"]),
                    speed_limit_kbps=r["speed_limit_kbps"],
                    created_at=r["created_at"],
                )
                for r in rows
            ]

    def get_queue(self, queue_id: str) -> QueueConfig | None:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("SELECT * FROM queues WHERE id = ?", (queue_id,))
            r = cur.fetchone()
            if not r:
                return None
            return QueueConfig(
                id=r["id"],
                name=r["name"],
                max_concurrent=r["max_concurrent"],
                is_active=bool(r["is_active"]),
                auto_start=bool(r["auto_start"]),
                speed_limit_kbps=r["speed_limit_kbps"],
                created_at=r["created_at"],
            )

    def upsert_queue(self, queue: QueueConfig) -> None:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO queues (id, name, max_concurrent, is_active, auto_start, speed_limit_kbps, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    max_concurrent = excluded.max_concurrent,
                    is_active = excluded.is_active,
                    auto_start = excluded.auto_start,
                    speed_limit_kbps = excluded.speed_limit_kbps
                """,
                (
                    queue.id,
                    queue.name,
                    queue.max_concurrent,
                    1 if queue.is_active else 0,
                    1 if queue.auto_start else 0,
                    queue.speed_limit_kbps,
                    queue.created_at,
                ),
            )
            self._conn.commit()

    def delete_queue(self, queue_id: str) -> bool:
        if queue_id == "main":
            return False
        with self._lock:
            self._conn.execute("UPDATE downloads SET queue_id = 'main' WHERE queue_id = ?", (queue_id,))
            cur = self._conn.execute("DELETE FROM queues WHERE id = ?", (queue_id,))
            self._conn.commit()
            return cur.rowcount > 0

    # -------------------- Schedules --------------------

    def list_schedules(self) -> list[ScheduleTask]:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("SELECT * FROM schedules ORDER BY created_at DESC")
            rows = cur.fetchall()
            result: list[ScheduleTask] = []
            for r in rows:
                try:
                    days = json.loads(r["days_of_week_json"] or "[]")
                except Exception:
                    days = []
                result.append(
                    ScheduleTask(
                        id=r["id"],
                        name=r["name"],
                        target_type=r["target_type"],
                        target_id=r["target_id"],
                        start_time=r["start_time"],
                        stop_time=r["stop_time"],
                        days_of_week=days,
                        one_time_date=r["one_time_date"],
                        enabled=bool(r["enabled"]),
                        post_action=r["post_action"],
                        last_triggered_at=r["last_triggered_at"],
                        created_at=r["created_at"],
                    )
                )
            return result

    def upsert_schedule(self, task: ScheduleTask) -> None:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO schedules (
                    id, name, target_type, target_id, start_time, stop_time,
                    days_of_week_json, one_time_date, enabled, post_action,
                    last_triggered_at, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    target_type = excluded.target_type,
                    target_id = excluded.target_id,
                    start_time = excluded.start_time,
                    stop_time = excluded.stop_time,
                    days_of_week_json = excluded.days_of_week_json,
                    one_time_date = excluded.one_time_date,
                    enabled = excluded.enabled,
                    post_action = excluded.post_action,
                    last_triggered_at = excluded.last_triggered_at
                """,
                (
                    task.id,
                    task.name,
                    task.target_type,
                    task.target_id,
                    task.start_time,
                    task.stop_time,
                    json.dumps(task.days_of_week),
                    task.one_time_date,
                    1 if task.enabled else 0,
                    task.post_action,
                    task.last_triggered_at,
                    task.created_at,
                ),
            )
            self._conn.commit()

    def delete_schedule(self, schedule_id: str) -> bool:
        with self._lock:
            cur = self._conn.execute("DELETE FROM schedules WHERE id = ?", (schedule_id,))
            self._conn.commit()
            return cur.rowcount > 0

    def get_statistics(self) -> dict[str, Any]:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute(
                """
                SELECT
                    COUNT(*) as total_count,
                    SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed_count,
                    SUM(CASE WHEN status = 'downloading' THEN 1 ELSE 0 END) as active_count,
                    SUM(CASE WHEN status = 'paused' THEN 1 ELSE 0 END) as paused_count,
                    SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END) as queued_count,
                    SUM(CASE WHEN status IN ('failed', 'expired_url') THEN 1 ELSE 0 END) as failed_count,
                    COALESCE(SUM(downloaded_size), 0) as total_bytes_downloaded
                FROM downloads
                """
            )
            row = cur.fetchone()
            cur.execute(
                """
                SELECT category, COUNT(*) as count, COALESCE(SUM(downloaded_size), 0) as bytes
                FROM downloads
                GROUP BY category
                """
            )
            cat_rows = cur.fetchall()
            return {
                "total_count": row["total_count"] or 0,
                "completed_count": row["completed_count"] or 0,
                "active_count": row["active_count"] or 0,
                "paused_count": row["paused_count"] or 0,
                "queued_count": row["queued_count"] or 0,
                "failed_count": row["failed_count"] or 0,
                "total_bytes_downloaded": row["total_bytes_downloaded"] or 0,
                "categories": [
                    {"category": cr["category"], "count": cr["count"], "bytes": cr["bytes"]}
                    for cr in cat_rows
                ],
            }

    # -------------------- Mobile Auth, Devices, Sessions & Pairing --------------------

    def create_pairing_code(self, code_hash: str, scopes: list[str], expires_at: str) -> None:
        with self._lock:
            now = utc_now_iso()
            self._conn.execute(
                """
                INSERT INTO pairing_codes (code_hash, scopes_json, expires_at, created_at, used_at)
                VALUES (?, ?, ?, ?, NULL)
                """,
                (code_hash, json.dumps(scopes), expires_at, now),
            )
            self._conn.commit()

    def consume_pairing_code(self, code_hash: str) -> dict[str, Any] | None:
        """Atomically consume a pairing code if unused and not expired."""
        from datetime import datetime, timezone

        with self._lock:
            cur = self._conn.cursor()
            cur.execute("SELECT * FROM pairing_codes WHERE code_hash = ?", (code_hash,))
            row = cur.fetchone()
            if not row or row["used_at"] is not None:
                return None
            try:
                exp_dt = datetime.fromisoformat(str(row["expires_at"]).replace("Z", "+00:00"))
                if exp_dt <= datetime.now(tz=timezone.utc):
                    return None
            except Exception:
                return None

            now = utc_now_iso()
            cur = self._conn.execute(
                "UPDATE pairing_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL",
                (now, code_hash),
            )
            self._conn.commit()
            if cur.rowcount == 0:
                return None
            try:
                scopes = json.loads(row["scopes_json"] or "[]")
            except Exception:
                scopes = []
            return {"scopes": scopes, "created_at": row["created_at"], "expires_at": row["expires_at"]}

    def create_mobile_device_and_session(
        self,
        device_id: str,
        device_name: str,
        platform: str,
        scopes: list[str],
        session_id: str,
        family_id: str,
        refresh_token_hash: str,
        expires_at: str,
    ) -> dict[str, Any]:
        with self._lock:
            now = utc_now_iso()
            scopes_json = json.dumps(scopes)
            self._conn.execute(
                """
                INSERT INTO mobile_devices (id, name, platform, scopes_json, created_at, last_seen_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (device_id, device_name, platform, scopes_json, now, now),
            )
            self._conn.execute(
                """
                INSERT INTO mobile_sessions (
                    id, device_id, family_id, refresh_token_hash, expires_at,
                    created_at, last_used_at, revoked_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
                """,
                (session_id, device_id, family_id, refresh_token_hash, expires_at, now, now),
            )
            self._conn.commit()
            return {
                "id": device_id,
                "name": device_name,
                "platform": platform,
                "scopes": list(scopes),
                "created_at": now,
                "last_seen_at": now,
            }

    def get_session(self, session_id: str) -> dict[str, Any] | None:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute(
                """
                SELECT s.*, d.name as device_name, d.platform as platform,
                       d.scopes_json as scopes_json, d.created_at as device_created_at
                FROM mobile_sessions s
                JOIN mobile_devices d ON d.id = s.device_id
                WHERE s.id = ?
                """,
                (session_id,),
            )
            row = cur.fetchone()
            if not row:
                return None
            return self._row_to_session(row)

    def get_session_by_refresh_hash(self, token_hash: str) -> dict[str, Any] | None:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute(
                """
                SELECT s.*, d.name as device_name, d.platform as platform,
                       d.scopes_json as scopes_json, d.created_at as device_created_at
                FROM mobile_sessions s
                JOIN mobile_devices d ON d.id = s.device_id
                WHERE s.refresh_token_hash = ?
                """,
                (token_hash,),
            )
            row = cur.fetchone()
            if not row:
                return None
            return self._row_to_session(row)

    def find_rotated_refresh_token(self, token_hash: str) -> dict[str, Any] | None:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("SELECT * FROM rotated_refresh_tokens WHERE token_hash = ?", (token_hash,))
            row = cur.fetchone()
            if not row:
                return None
            return {
                "token_hash": row["token_hash"],
                "session_id": row["session_id"],
                "family_id": row["family_id"],
                "rotated_at": row["rotated_at"],
            }

    def rotate_session_refresh_token(
        self,
        session_id: str,
        family_id: str,
        old_token_hash: str,
        new_token_hash: str,
        new_expires_at: str,
    ) -> bool:
        with self._lock:
            now = utc_now_iso()
            cur = self._conn.execute(
                """
                UPDATE mobile_sessions
                SET refresh_token_hash = ?, expires_at = ?, last_used_at = ?
                WHERE id = ? AND refresh_token_hash = ? AND revoked_at IS NULL
                """,
                (new_token_hash, new_expires_at, now, session_id, old_token_hash),
            )
            if cur.rowcount == 0:
                self._conn.rollback()
                return False
            self._conn.execute(
                """
                INSERT OR REPLACE INTO rotated_refresh_tokens (token_hash, session_id, family_id, rotated_at)
                VALUES (?, ?, ?, ?)
                """,
                (old_token_hash, session_id, family_id, now),
            )
            self._conn.execute(
                """
                UPDATE mobile_devices
                SET last_seen_at = ?
                WHERE id = (SELECT device_id FROM mobile_sessions WHERE id = ?)
                """,
                (now, session_id),
            )
            self._conn.commit()
            return True

    def revoke_session(self, session_id: str) -> bool:
        with self._lock:
            now = utc_now_iso()
            cur = self._conn.execute(
                "UPDATE mobile_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
                (now, session_id),
            )
            self._conn.commit()
            return cur.rowcount > 0

    def revoke_session_family(self, family_id: str) -> int:
        with self._lock:
            now = utc_now_iso()
            cur = self._conn.execute(
                "UPDATE mobile_sessions SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL",
                (now, family_id),
            )
            self._conn.commit()
            return cur.rowcount

    def revoke_all_mobile_sessions(self) -> int:
        with self._lock:
            now = utc_now_iso()
            cur = self._conn.execute(
                "UPDATE mobile_sessions SET revoked_at = ? WHERE revoked_at IS NULL",
                (now,),
            )
            self._conn.commit()
            return cur.rowcount

    def list_active_mobile_sessions(self) -> list[dict[str, Any]]:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute(
                """
                SELECT s.id, s.device_id, d.name as device_name, d.platform, d.scopes_json,
                       s.created_at, s.last_used_at, s.expires_at
                FROM mobile_sessions s
                JOIN mobile_devices d ON d.id = s.device_id
                WHERE s.revoked_at IS NULL
                ORDER BY s.last_used_at DESC
                """
            )
            rows = cur.fetchall()
            out: list[dict[str, Any]] = []
            for r in rows:
                try:
                    scopes = json.loads(r["scopes_json"] or "[]")
                except Exception:
                    scopes = []
                out.append(
                    {
                        "id": r["id"],
                        "device_id": r["device_id"],
                        "device_name": r["device_name"],
                        "platform": r["platform"],
                        "scopes": scopes,
                        "created_at": r["created_at"],
                        "last_used_at": r["last_used_at"],
                        "expires_at": r["expires_at"],
                    }
                )
            return out

    def touch_device_last_seen(self, device_id: str, session_id: str | None = None) -> None:
        with self._lock:
            now = utc_now_iso()
            self._conn.execute(
                "UPDATE mobile_devices SET last_seen_at = ? WHERE id = ?",
                (now, device_id),
            )
            if session_id:
                self._conn.execute(
                    "UPDATE mobile_sessions SET last_used_at = ? WHERE id = ?",
                    (now, session_id),
                )
            self._conn.commit()

    @staticmethod
    def _row_to_session(row: sqlite3.Row) -> dict[str, Any]:
        try:
            scopes = json.loads(row["scopes_json"] or "[]")
        except Exception:
            scopes = []
        return {
            "id": row["id"],
            "device_id": row["device_id"],
            "family_id": row["family_id"],
            "refresh_token_hash": row["refresh_token_hash"],
            "expires_at": row["expires_at"],
            "created_at": row["created_at"],
            "last_used_at": row["last_used_at"],
            "revoked_at": row["revoked_at"],
            "device_name": row["device_name"],
            "platform": row["platform"],
            "device_created_at": row["device_created_at"],
            "scopes": scopes,
        }

