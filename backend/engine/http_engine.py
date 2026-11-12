"""Multi-connection HTTP download engine with HTTP Range splitting, dynamic segmentation, pause/resume, and retries."""

from __future__ import annotations

import asyncio
import hashlib
import os
import shutil
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Awaitable, Callable

import aiohttp

from backend.core.models import (
    AppSettings,
    DownloadItem,
    DownloadStatus,
    SegmentState,
    SegmentStatus,
    utc_now_iso,
)
from backend.database.db import Database
from backend.utils.logger import get_logger
from backend.utils.network import (
    SpeedLimiter,
    SpeedMonitor,
    extract_filename_from_url_or_headers,
    parse_content_range,
)

logger = get_logger("http_engine")

ProgressCallback = Callable[[DownloadItem], Awaitable[None]]

CHUNK_SIZE = 256 * 1024  # 256 KiB socket read chunks for maximum throughput
WRITE_BUFFER_SIZE = 1024 * 1024  # 1 MiB coalesced disk write buffer
ASSEMBLE_BUFFER_SIZE = 4 * 1024 * 1024  # 4 MiB contiguous file assembly buffer


class ExpiredUrlError(Exception):
    """Raised when a server returns 401/403/410 indicating an expired signed URL or session."""


class RangeNotSupportedError(Exception):
    """Raised when a server ignores Range headers on a mid-stream resume."""


@dataclass
class ProbeResult:
    url: str
    filename: str
    total_size: int
    supports_range: bool
    mime_type: str | None
    etag: str | None
    last_modified: str | None


class HttpDownloadEngine:
    """Manages multi-connection segmented HTTP/HTTPS downloads."""

    def __init__(
        self,
        db: Database,
        settings_getter: Callable[[], AppSettings],
        speed_limiter: SpeedLimiter,
        on_progress: ProgressCallback | None = None,
    ) -> None:
        self.db = db
        self.get_settings = settings_getter
        self.speed_limiter = speed_limiter
        self.on_progress = on_progress
        self._cancel_events: dict[str, asyncio.Event] = {}
        self._pause_reasons: dict[str, str] = {}
        self._split_locks: dict[str, asyncio.Lock] = {}
        self._speed_monitors: dict[str, SpeedMonitor] = {}
        self._shared_connector: aiohttp.TCPConnector | None = None
        self._shared_session: aiohttp.ClientSession | None = None
        self._session_loop: asyncio.AbstractEventLoop | None = None

    async def _get_shared_session(self) -> aiohttp.ClientSession:
        """Return a pooled ClientSession with DNS caching and TCP keep-alive reuse across probes and segments."""
        loop = asyncio.get_running_loop()
        if (
            self._shared_session is None
            or self._shared_session.closed
            or self._session_loop is not loop
        ):
            if self._shared_session is not None and not self._shared_session.closed:
                try:
                    await self._shared_session.close()
                except Exception:
                    pass
            self._shared_connector = aiohttp.TCPConnector(
                limit=128,
                limit_per_host=32,
                ttl_dns_cache=300,
                use_dns_cache=True,
                enable_cleanup_closed=True,
                keepalive_timeout=60.0,
                ssl=False,
            )
            timeout = aiohttp.ClientTimeout(total=None, sock_connect=15.0, sock_read=30.0)
            self._shared_session = aiohttp.ClientSession(
                connector=self._shared_connector,
                timeout=timeout,
                read_bufsize=2 * 1024 * 1024,
            )
            self._session_loop = loop
        return self._shared_session

    async def close(self) -> None:
        """Close the shared HTTP connection pool."""
        if self._shared_session is not None and not self._shared_session.closed:
            try:
                await self._shared_session.close()
            except Exception:
                pass
        self._shared_session = None
        self._shared_connector = None

    def _build_headers(self, item_headers: dict[str, str] | None = None) -> dict[str, str]:
        settings = self.get_settings()
        headers = {
            "User-Agent": settings.user_agent,
            "Accept": "*/*",
            "Accept-Encoding": "identity",
            "Connection": "keep-alive",
        }
        if item_headers:
            for k, v in item_headers.items():
                if v:
                    headers[k] = v
        return headers

    async def probe_url(
        self,
        url: str,
        custom_headers: dict[str, str] | None = None,
        timeout_sec: float = 20.0,
    ) -> ProbeResult:
        """Inspect remote URL headers and range capabilities using Range: bytes=0-0 and HEAD fallback."""
        headers = self._build_headers(custom_headers)
        settings = self.get_settings()
        proxy = settings.proxy_url or None
        timeout = aiohttp.ClientTimeout(total=timeout_sec, connect=10.0)

        session = await self._get_shared_session()
        # First try GET with Range: bytes=0-0 (exact IDM probe behavior, reusing pooled session)
        probe_headers = dict(headers)
        probe_headers["Range"] = "bytes=0-0"
        try:
            async with session.get(
                url,
                headers=probe_headers,
                allow_redirects=True,
                proxy=proxy,
                timeout=timeout,
            ) as resp:
                final_url = str(resp.url)
                resp_headers = {k: v for k, v in resp.headers.items()}
                filename = extract_filename_from_url_or_headers(final_url, resp_headers)
                mime_type = resp.headers.get("Content-Type", "").split(";")[0].strip() or None
                etag = resp.headers.get("ETag")
                last_modified = resp.headers.get("Last-Modified")

                if resp.status == 206:
                    cr = parse_content_range(resp.headers.get("Content-Range"))
                    total_size = cr[2] if (cr and cr[2] is not None) else 0
                    if total_size == 0 and resp.headers.get("Content-Length"):
                        total_size = int(resp.headers["Content-Length"])
                    return ProbeResult(
                        url=final_url,
                        filename=filename,
                        total_size=total_size,
                        supports_range=True,
                        mime_type=mime_type,
                        etag=etag,
                        last_modified=last_modified,
                    )

                if resp.status == 200:
                    accept_ranges = resp.headers.get("Accept-Ranges", "").lower() == "bytes"
                    cl = resp.headers.get("Content-Length")
                    total_size = int(cl) if (cl and cl.isdigit()) else 0
                    return ProbeResult(
                        url=final_url,
                        filename=filename,
                        total_size=total_size,
                        supports_range=accept_ranges and total_size > 0,
                        mime_type=mime_type,
                        etag=etag,
                        last_modified=last_modified,
                    )
        except Exception as exc:
            logger.debug("Range probe failed for %s (%s), trying HEAD fallback", url, exc)

        # Fallback to HEAD request
        async with session.head(
            url,
            headers=headers,
            allow_redirects=True,
            proxy=proxy,
            timeout=timeout,
        ) as resp:
            if resp.status in (401, 403, 410):
                raise ExpiredUrlError(f"Server returned HTTP {resp.status} during URL probe.")
            if resp.status >= 400:
                resp.raise_for_status()
            final_url = str(resp.url)
            resp_headers = {k: v for k, v in resp.headers.items()}
            filename = extract_filename_from_url_or_headers(final_url, resp_headers)
            mime_type = resp.headers.get("Content-Type", "").split(";")[0].strip() or None
            etag = resp.headers.get("ETag")
            last_modified = resp.headers.get("Last-Modified")
            accept_ranges = resp.headers.get("Accept-Ranges", "").lower() == "bytes"
            cl = resp.headers.get("Content-Length")
            total_size = int(cl) if (cl and cl.isdigit()) else 0
            return ProbeResult(
                url=final_url,
                filename=filename,
                total_size=total_size,
                supports_range=accept_ranges and total_size > 0,
                mime_type=mime_type,
                etag=etag,
                last_modified=last_modified,
            )

    def request_pause(self, download_id: str) -> None:
        """Signal an active download to pause cleanly."""
        self._pause_reasons[download_id] = DownloadStatus.PAUSED.value
        ev = self._cancel_events.get(download_id)
        if ev:
            ev.set()

    def request_cancel(self, download_id: str) -> None:
        """Signal an active download to cancel and clean up temporary parts."""
        self._pause_reasons[download_id] = DownloadStatus.CANCELLED.value
        ev = self._cancel_events.get(download_id)
        if ev:
            ev.set()

    async def execute_download(self, item: DownloadItem) -> DownloadItem:
        """Run or resume a segmented HTTP download to completion."""
        settings = self.get_settings()
        cancel_event = asyncio.Event()
        self._cancel_events[item.id] = cancel_event
        self._pause_reasons.pop(item.id, None)
        self._split_locks[item.id] = asyncio.Lock()

        parts_dir = Path(settings.temp_dir) / item.id
        parts_dir.mkdir(parents=True, exist_ok=True)

        try:
            item.status = DownloadStatus.PROBING.value
            item.error_message = None
            self.db.upsert_download(item)
            await self._emit_progress(item)

            # Probe server if total_size is unknown or no segments exist yet
            if item.total_size <= 0 or not item.segments:
                try:
                    probe = await self.probe_url(item.url, item.headers)
                    if probe.total_size > 0:
                        item.total_size = probe.total_size
                    item.supports_range = probe.supports_range
                    item.mime_type = probe.mime_type or item.mime_type
                    item.etag = probe.etag or item.etag
                    item.last_modified = probe.last_modified or item.last_modified
                except Exception as exc:
                    logger.warning("Initial probe failed for %s, proceeding with direct GET: %s", item.id, exc)

            # Initialize or reconcile segments
            self._prepare_segments(item, parts_dir, settings)
            self._speed_monitors[item.id] = SpeedMonitor(window_seconds=4.0)
            item.status = DownloadStatus.DOWNLOADING.value
            self.db.upsert_download(item)
            await self._emit_progress(item)

            session = await self._get_shared_session()
            await self._run_workers(session, item, parts_dir, cancel_event, settings)

            # Check if paused or cancelled
            item.downloaded_size = sum(s.downloaded_bytes for s in item.segments)
            if cancel_event.is_set():
                reason = self._pause_reasons.get(item.id, DownloadStatus.PAUSED.value)
                item.status = reason
                item.speed = 0.0
                item.eta = None
                for seg in item.segments:
                    if seg.status == SegmentStatus.DOWNLOADING.value:
                        seg.status = SegmentStatus.PAUSED.value
                        seg.speed = 0.0
                if reason == DownloadStatus.CANCELLED.value:
                    shutil.rmtree(parts_dir, ignore_errors=True)
                self.db.upsert_download(item)
                await self._emit_progress(item)
                return item

            # Verify all segments completed
            incomplete = [s for s in item.segments if s.status != SegmentStatus.COMPLETED.value]
            if incomplete:
                raise RuntimeError(f"{len(incomplete)} segment(s) did not complete cleanly.")

            # Assemble segments into final destination file
            item.status = DownloadStatus.ASSEMBLING.value
            item.speed = 0.0
            item.eta = 0
            self.db.upsert_download(item)
            await self._emit_progress(item)

            computed_sha256 = await asyncio.to_thread(self._assemble_file, item)
            if item.checksum_sha256 and computed_sha256.lower() != item.checksum_sha256.lower():
                raise ValueError(
                    f"SHA-256 checksum mismatch: expected {item.checksum_sha256}, got {computed_sha256}"
                )
            item.checksum_sha256 = computed_sha256

            # Clean up temporary parts directory
            shutil.rmtree(parts_dir, ignore_errors=True)

            item.status = DownloadStatus.COMPLETED.value
            if item.total_size <= 0:
                item.total_size = item.downloaded_size
            else:
                item.downloaded_size = item.total_size
            item.completed_at = utc_now_iso()
            item.speed = 0.0
            item.eta = 0
            self.db.upsert_download(item)
            await self._emit_progress(item)
            return item

        except ExpiredUrlError as exc:
            item.status = DownloadStatus.EXPIRED_URL.value
            item.error_message = str(exc)
            item.speed = 0.0
            item.eta = None
            self.db.upsert_download(item)
            await self._emit_progress(item)
            return item
        except Exception as exc:
            if cancel_event.is_set():
                reason = self._pause_reasons.get(item.id, DownloadStatus.PAUSED.value)
                item.status = reason
                item.speed = 0.0
                item.eta = None
            else:
                logger.error("Download %s failed: %s", item.id, exc)
                item.status = DownloadStatus.FAILED.value
                item.error_message = str(exc)
                item.speed = 0.0
                item.eta = None
            self.db.upsert_download(item)
            await self._emit_progress(item)
            return item
        finally:
            self._cancel_events.pop(item.id, None)
            self._split_locks.pop(item.id, None)
            self._speed_monitors.pop(item.id, None)

    def _prepare_segments(self, item: DownloadItem, parts_dir: Path, settings: AppSettings) -> None:
        """Create initial segments or reconcile on-disk byte counts for resumed segments."""
        min_seg_bytes = max(64 * 1024, settings.min_segment_size_kb * 1024)

        if item.segments:
            # Reconcile existing segments from disk for accurate resume
            total_downloaded = 0
            for seg in item.segments:
                if not seg.temp_path:
                    seg.temp_path = str(parts_dir / f"seg_{seg.index}.part")
                part_file = Path(seg.temp_path)
                if part_file.exists():
                    disk_size = part_file.stat().st_size
                    if seg.end_byte >= 0 and disk_size > seg.total_bytes:
                        with part_file.open("r+b") as f:
                            f.truncate(seg.total_bytes)
                        disk_size = seg.total_bytes
                    seg.downloaded_bytes = disk_size
                    if seg.end_byte >= 0 and seg.downloaded_bytes >= seg.total_bytes:
                        seg.status = SegmentStatus.COMPLETED.value
                    else:
                        if not item.supports_range and seg.downloaded_bytes > 0:
                            # Cannot resume non-range stream mid-way; restart segment 0
                            part_file.unlink(missing_ok=True)
                            seg.downloaded_bytes = 0
                        seg.status = SegmentStatus.PENDING.value
                else:
                    seg.downloaded_bytes = 0
                    seg.status = SegmentStatus.PENDING.value
                total_downloaded += seg.downloaded_bytes
            item.downloaded_size = total_downloaded
            return

        # Fresh segment layout
        if not item.supports_range or item.total_size <= min_seg_bytes or item.connections <= 1:
            end_byte = item.total_size - 1 if item.total_size > 0 else -1
            item.segments = [
                SegmentState(
                    download_id=item.id,
                    index=0,
                    start_byte=0,
                    end_byte=end_byte,
                    downloaded_bytes=0,
                    status=SegmentStatus.PENDING.value,
                    temp_path=str(parts_dir / "seg_0.part"),
                )
            ]
            item.downloaded_size = 0
            return

        num_conns = min(
            max(1, item.connections),
            max(1, item.total_size // min_seg_bytes),
        )
        base_chunk = item.total_size // num_conns
        segments: list[SegmentState] = []
        offset = 0
        for idx in range(num_conns):
            start_b = offset
            end_b = (item.total_size - 1) if (idx == num_conns - 1) else (offset + base_chunk - 1)
            segments.append(
                SegmentState(
                    download_id=item.id,
                    index=idx,
                    start_byte=start_b,
                    end_byte=end_b,
                    downloaded_bytes=0,
                    status=SegmentStatus.PENDING.value,
                    temp_path=str(parts_dir / f"seg_{idx}.part"),
                )
            )
            offset = end_b + 1

        item.segments = segments
        item.downloaded_size = 0

    async def _run_workers(
        self,
        session: aiohttp.ClientSession,
        item: DownloadItem,
        parts_dir: Path,
        cancel_event: asyncio.Event,
        settings: AppSettings,
    ) -> None:
        """Run segment download tasks and dynamically split large remaining segments when workers finish early."""
        active_tasks: set[asyncio.Task[None]] = set()
        progress_task = asyncio.create_task(self._periodic_progress_loop(item, cancel_event))

        def schedule_pending_segments() -> None:
            for seg in item.segments:
                if seg.status == SegmentStatus.PENDING.value:
                    seg.status = SegmentStatus.DOWNLOADING.value
                    t = asyncio.create_task(
                        self._download_segment_with_retries(session, item, seg, cancel_event, settings)
                    )
                    active_tasks.add(t)

        try:
            schedule_pending_segments()
            while active_tasks and not cancel_event.is_set():
                done, pending = await asyncio.wait(active_tasks, return_when=asyncio.FIRST_COMPLETED)
                active_tasks = set(pending)

                for d in done:
                    exc = d.exception()
                    if exc is not None:
                        cancel_event.set()
                        raise exc

                if cancel_event.is_set():
                    break

                # Multi-slot rate-aware dynamic segment splitting (steal work for ALL idle connections)
                if settings.dynamic_segmentation and item.supports_range:
                    while len(active_tasks) < item.connections and not cancel_event.is_set():
                        new_seg = await self._try_dynamic_split(item, parts_dir, settings)
                        if new_seg is None:
                            break
                        new_seg.status = SegmentStatus.DOWNLOADING.value
                        t = asyncio.create_task(
                            self._download_segment_with_retries(
                                session, item, new_seg, cancel_event, settings
                            )
                        )
                        active_tasks.add(t)

                schedule_pending_segments()
        finally:
            for t in active_tasks:
                t.cancel()
            progress_task.cancel()
            await asyncio.gather(*active_tasks, progress_task, return_exceptions=True)

    async def _try_dynamic_split(
        self,
        item: DownloadItem,
        parts_dir: Path,
        settings: AppSettings,
    ) -> SegmentState | None:
        """Split the slowest/longest-remaining in-flight segment in half if remaining bytes allow."""
        min_split_remaining = max(1024 * 1024, settings.min_segment_size_kb * 1024 * 2)
        lock = self._split_locks[item.id]
        async with lock:
            candidates = [
                s
                for s in item.segments
                if s.status == SegmentStatus.DOWNLOADING.value
                and s.downloaded_bytes > 0
                and s.remaining_bytes >= min_split_remaining
            ]
            if not candidates:
                return None

            # Prioritize the segment with the longest estimated time remaining (stealing from slow connections first)
            def _split_priority(seg: SegmentState) -> tuple[float, int]:
                eff_speed = seg.speed if seg.speed > 1024 else 0.0
                est_seconds = (seg.remaining_bytes / eff_speed) if eff_speed > 0 else float(seg.remaining_bytes)
                return (est_seconds, seg.remaining_bytes)

            largest = max(candidates, key=_split_priority)
            current_pos = largest.start_byte + largest.downloaded_bytes
            split_byte = current_pos + (largest.remaining_bytes // 2)
            if split_byte <= current_pos or split_byte >= largest.end_byte:
                return None

            old_end = largest.end_byte
            largest.end_byte = split_byte - 1
            new_idx = max(s.index for s in item.segments) + 1
            new_seg = SegmentState(
                download_id=item.id,
                index=new_idx,
                start_byte=split_byte,
                end_byte=old_end,
                downloaded_bytes=0,
                status=SegmentStatus.PENDING.value,
                temp_path=str(parts_dir / f"seg_{new_idx}.part"),
            )
            item.segments.append(new_seg)
            logger.info(
                "Dynamically split segment %d of download %s at byte %d..%d -> new segment %d",
                largest.index,
                item.id,
                split_byte,
                old_end,
                new_idx,
            )
            return new_seg

    async def _download_segment_with_retries(
        self,
        session: aiohttp.ClientSession,
        item: DownloadItem,
        seg: SegmentState,
        cancel_event: asyncio.Event,
        settings: AppSettings,
    ) -> None:
        """Download a single byte-range segment with automatic exponential backoff retries."""
        attempt = 0
        max_retries = max(0, item.max_retries)
        base_delay = max(1, item.retry_delay)

        while not cancel_event.is_set():
            try:
                await self._download_segment_once(session, item, seg, cancel_event, settings)
                return
            except (ExpiredUrlError, asyncio.CancelledError):
                seg.status = SegmentStatus.FAILED.value
                seg.speed = 0.0
                raise
            except Exception as exc:
                attempt += 1
                item.retry_count += 1
                seg.speed = 0.0
                if cancel_event.is_set():
                    seg.status = SegmentStatus.PAUSED.value
                    return
                if attempt > max_retries:
                    seg.status = SegmentStatus.FAILED.value
                    self.db.update_segment_progress(seg)
                    raise RuntimeError(
                        f"Segment {seg.index} failed after {max_retries} retries: {exc}"
                    ) from exc

                delay = min(30.0, base_delay * (1.5 ** (attempt - 1)))
                item.error_message = f"Retrying segment {seg.index + 1} ({attempt}/{max_retries}) after error: {exc}"
                logger.warning(
                    "Segment %d of %s failed (attempt %d/%d): %s. Retrying in %.1fs",
                    seg.index,
                    item.id,
                    attempt,
                    max_retries,
                    exc,
                    delay,
                )
                await self._emit_progress(item)
                await asyncio.sleep(delay)

    async def _download_segment_once(
        self,
        session: aiohttp.ClientSession,
        item: DownloadItem,
        seg: SegmentState,
        cancel_event: asyncio.Event,
        settings: AppSettings,
    ) -> None:
        """Perform the HTTP GET for a single segment's remaining byte range."""
        if seg.end_byte >= 0 and seg.downloaded_bytes >= seg.total_bytes:
            seg.status = SegmentStatus.COMPLETED.value
            seg.speed = 0.0
            self.db.update_segment_progress(seg)
            return

        headers = self._build_headers(item.headers)
        current_start = seg.start_byte + seg.downloaded_bytes
        use_range = item.supports_range and (current_start > 0 or seg.end_byte >= 0)
        if use_range:
            if seg.end_byte >= 0:
                headers["Range"] = f"bytes={current_start}-{seg.end_byte}"
            else:
                headers["Range"] = f"bytes={current_start}-"

        proxy = settings.proxy_url or None
        part_path = Path(seg.temp_path)
        part_path.parent.mkdir(parents=True, exist_ok=True)

        async with session.get(item.url, headers=headers, allow_redirects=True, proxy=proxy) as resp:
            if resp.status in (401, 403, 410):
                raise ExpiredUrlError(
                    f"Server returned HTTP {resp.status} ({resp.reason}). The download link may have expired; update the URL to resume."
                )
            if resp.status >= 400:
                raise aiohttp.ClientResponseError(
                    resp.request_info,
                    resp.history,
                    status=resp.status,
                    message=f"HTTP {resp.status}: {resp.reason}",
                    headers=resp.headers,
                )

            if use_range and current_start > 0 and resp.status == 200:
                if seg.index == 0:
                    # Server ignored Range header on segment 0; restart from byte 0
                    seg.downloaded_bytes = 0
                    current_start = 0
                else:
                    raise RangeNotSupportedError(
                        "Server returned 200 OK instead of 206 Partial Content for range request."
                    )

            if item.total_size <= 0 and seg.index == 0:
                cl = resp.headers.get("Content-Length")
                if cl and cl.isdigit():
                    item.total_size = int(cl)
                    seg.end_byte = item.total_size - 1

            mode = "ab" if seg.downloaded_bytes > 0 else "wb"
            window_start = time.monotonic()
            window_bytes = 0
            speed_monitor = self._speed_monitors.get(item.id)

            with part_path.open(mode, buffering=WRITE_BUFFER_SIZE) as f:
                async for chunk in resp.content.iter_chunked(CHUNK_SIZE):
                    if cancel_event.is_set():
                        seg.status = SegmentStatus.PAUSED.value
                        seg.speed = 0.0
                        f.flush()
                        self.db.update_segment_progress(seg)
                        return

                    if not chunk:
                        continue

                    # Respect dynamic end_byte if another worker split this segment
                    if seg.end_byte >= 0:
                        allowed = seg.total_bytes - seg.downloaded_bytes
                        if allowed <= 0:
                            break
                        if len(chunk) > allowed:
                            chunk = chunk[:allowed]

                    if self.speed_limiter.max_bytes_per_sec > 0:
                        await self.speed_limiter.consume(len(chunk))
                    f.write(chunk)
                    chunk_len = len(chunk)
                    seg.downloaded_bytes += chunk_len
                    window_bytes += chunk_len

                    now = time.monotonic()
                    if speed_monitor is not None:
                        speed_monitor.add_sample(chunk_len, now)
                    elapsed = now - window_start
                    if elapsed >= 0.05:
                        inst_seg_rate = window_bytes / elapsed
                        seg.speed = (
                            inst_seg_rate
                            if inst_seg_rate >= seg.speed
                            else (0.75 * inst_seg_rate + 0.25 * seg.speed)
                        )
                        window_start = now
                        window_bytes = 0

                    if seg.end_byte >= 0 and seg.downloaded_bytes >= seg.total_bytes:
                        break

                f.flush()

        seg.speed = 0.0
        seg.status = SegmentStatus.COMPLETED.value

    async def _periodic_progress_loop(
        self,
        item: DownloadItem,
        cancel_event: asyncio.Event,
    ) -> None:
        """Aggregate segment byte counts and smoothed speeds every 250ms and checkpoint SQLite every 1.5s."""
        last_db_commit = time.monotonic()
        while not cancel_event.is_set():
            await asyncio.sleep(0.25)
            now = time.monotonic()
            item.downloaded_size = sum(s.downloaded_bytes for s in item.segments)
            inst_speed = sum(s.speed for s in item.segments if s.status == SegmentStatus.DOWNLOADING.value)
            monitor = self._speed_monitors.get(item.id)
            avg_speed = monitor.average(now) if monitor is not None else 0.0
            item.speed = max(avg_speed, inst_speed)
            if item.speed > 0 and item.total_size > item.downloaded_size:
                remaining = item.total_size - item.downloaded_size
                item.eta = int(remaining / item.speed)
            else:
                item.eta = None
            if (now - last_db_commit) >= 1.5:
                last_db_commit = now
                await asyncio.to_thread(self.db.upsert_download, item)
            await self._emit_progress(item)

    async def _emit_progress(self, item: DownloadItem) -> None:
        if self.on_progress is not None:
            try:
                await self.on_progress(item)
            except Exception as exc:
                logger.debug("Progress callback error for %s: %s", item.id, exc)

    def _assemble_file(self, item: DownloadItem) -> str:
        """Join all segment part files in byte-offset order into the target destination file and return SHA-256."""
        dest_path = Path(item.destination)
        dest_path.parent.mkdir(parents=True, exist_ok=True)
        temp_assembled = dest_path.with_suffix(dest_path.suffix + ".idm_assembling")

        sorted_segments = sorted(item.segments, key=lambda s: s.start_byte)
        hasher = hashlib.sha256()

        with temp_assembled.open("wb", buffering=ASSEMBLE_BUFFER_SIZE) as out_f:
            for seg in sorted_segments:
                part_path = Path(seg.temp_path)
                if not part_path.exists():
                    raise FileNotFoundError(f"Missing segment part file: {part_path}")
                bytes_needed = seg.total_bytes if seg.end_byte >= 0 else seg.downloaded_bytes
                bytes_copied = 0
                with part_path.open("rb", buffering=ASSEMBLE_BUFFER_SIZE) as in_f:
                    while bytes_copied < bytes_needed:
                        to_read = min(ASSEMBLE_BUFFER_SIZE, bytes_needed - bytes_copied)
                        buf = in_f.read(to_read)
                        if not buf:
                            break
                        out_f.write(buf)
                        hasher.update(buf)
                        bytes_copied += len(buf)
            out_f.flush()

        if dest_path.exists():
            dest_path.unlink()
        os.replace(temp_assembled, dest_path)
        return hasher.hexdigest()
