"""Network utilities: URL validation, Content-Disposition parsing, Content-Range parsing, and speed limiting."""

from __future__ import annotations

import asyncio
import re
import time
from collections import deque
from typing import Any
from urllib.parse import parse_qs, unquote, unquote_plus, urlparse

from backend.utils.organizer import sanitize_filename

CONTENT_DISPOSITION_FILENAME_STAR = re.compile(r"filename\*\s*=\s*([^'\";]+)'[^']*'?([^;\r\n]+)", re.IGNORECASE)
CONTENT_DISPOSITION_FILENAME = re.compile(r'filename\s*=\s*"?([^";\r\n]+)"?', re.IGNORECASE)
CONTENT_RANGE_REGEX = re.compile(r"bytes\s+(\d+)-(\d+)/(\d+|\*)", re.IGNORECASE)
BTIH_REGEX = re.compile(r"xt=urn:bt(?:ih|mh):([A-Za-z0-9]+)", re.IGNORECASE)
VIDEO_RELEASE_HINT_REGEX = re.compile(
    r"\b(2160p|1080p|720p|480p|4k|uhd|webrip|web-dl|bluray|bdrip|hdr|dv|x264|x265|hevc|h264|h265|s\d{2}e\d{2})\b",
    re.IGNORECASE,
)


def is_magnet_url(url: str) -> bool:
    """Return True if the URL is a valid BitTorrent magnet link."""
    if not url or not isinstance(url, str):
        return False
    raw = url.strip()
    return raw.lower().startswith("magnet:?") and bool(BTIH_REGEX.search(raw))


def is_torrent_url(url: str) -> bool:
    """Return True if the URL is a magnet link or points to a .torrent file."""
    if is_magnet_url(url):
        return True
    if not url or not isinstance(url, str):
        return False
    try:
        parsed = urlparse(url.strip())
        return parsed.scheme.lower() in ("http", "https") and parsed.path.lower().endswith(".torrent")
    except ValueError:
        return False


def parse_magnet_metadata(url: str) -> dict[str, Any]:
    """Extract info_hash, display_name (dn), and tracker URLs (tr) from a magnet URI."""
    raw = (url or "").strip()
    query = raw.split("?", 1)[1] if "?" in raw else ""
    qs = parse_qs(query)

    btih_match = BTIH_REGEX.search(raw)
    info_hash = btih_match.group(1).lower() if btih_match else ""

    dn_list = qs.get("dn") or []
    display_name = unquote_plus(dn_list[0]).strip() if dn_list else ""
    if not display_name:
        display_name = f"magnet_{info_hash[:12]}" if info_hash else "torrent_download"

    trackers = [unquote_plus(tr).strip() for tr in (qs.get("tr") or []) if tr.strip()]
    return {
        "info_hash": info_hash,
        "display_name": sanitize_filename(display_name),
        "raw_display_name": display_name,
        "trackers": trackers,
    }


def infer_torrent_category(name: str) -> str:
    """Infer download category from a torrent or magnet display name."""
    lower = (name or "").lower()
    if VIDEO_RELEASE_HINT_REGEX.search(lower) or lower.endswith((".mkv", ".mp4", ".avi", ".mov", ".webm")):
        return "Videos"
    if lower.endswith((".mp3", ".flac", ".wav", ".m4a", ".aac", ".ogg")) or "flac" in lower or "320kbps" in lower:
        return "Music"
    if lower.endswith((".iso", ".exe", ".msi", ".dmg")):
        return "Programs"
    if lower.endswith((".zip", ".rar", ".7z", ".tar.gz")):
        return "Archives"
    if lower.endswith((".pdf", ".epub", ".mobi")):
        return "Documents"
    return "Videos" if VIDEO_RELEASE_HINT_REGEX.search(lower) else "Other"


def validate_url(url: str) -> bool:
    """Validate that a URL uses http, https, or magnet:? and is well-formed."""
    if not url or not isinstance(url, str):
        return False
    raw = url.strip()
    if is_magnet_url(raw):
        return True
    try:
        parsed = urlparse(raw)
        return parsed.scheme.lower() in ("http", "https") and bool(parsed.netloc)
    except ValueError:
        return False


def extract_filename_from_url_or_headers(url: str, headers: dict[str, str] | None = None) -> str:
    """Derive a clean filename from magnet dn=, HTTP Content-Disposition header, or URL path."""
    if is_magnet_url(url):
        meta = parse_magnet_metadata(url)
        return meta["display_name"]

    if headers:
        cd = headers.get("Content-Disposition") or headers.get("content-disposition")
        if cd:
            match_star = CONTENT_DISPOSITION_FILENAME_STAR.search(cd)
            if match_star:
                encoding, raw_name = match_star.groups()
                try:
                    decoded = unquote(raw_name.strip().strip('"'), encoding=encoding or "utf-8")
                    return sanitize_filename(decoded)
                except Exception:
                    pass
            match_std = CONTENT_DISPOSITION_FILENAME.search(cd)
            if match_std:
                raw_name = unquote(match_std.group(1).strip().strip('"'))
                return sanitize_filename(raw_name)

    parsed = urlparse(url)
    path_name = unquote(parsed.path.rsplit("/", 1)[-1]) if parsed.path else ""
    if path_name and "." in path_name:
        return sanitize_filename(path_name)
    if path_name:
        return sanitize_filename(path_name)
    host_part = parsed.hostname or "download"
    return sanitize_filename(f"{host_part}_file.bin")


def parse_content_range(header_value: str | None) -> tuple[int, int, int | None] | None:
    """Parse HTTP Content-Range header (e.g. 'bytes 0-1023/2048')."""
    if not header_value:
        return None
    match = CONTENT_RANGE_REGEX.search(header_value)
    if not match:
        return None
    start_str, end_str, total_str = match.groups()
    start = int(start_str)
    end = int(end_str)
    total = None if total_str == "*" else int(total_str)
    return start, end, total


class SpeedMonitor:
    """Time-bucketed sliding-window transfer rate monitor with EMA smoothing (inspired by qBittorrent's SpeedMonitor)."""

    BUCKET_SECONDS = 0.1  # 100ms aggregation buckets

    def __init__(self, window_seconds: float = 4.0, max_samples: int = 64) -> None:
        self.window_seconds = max(0.5, float(window_seconds))
        self._samples: deque[tuple[float, int]] = deque(maxlen=max(16, max_samples))
        self._ema_rate: float = 0.0
        self._first_sample_ts: float | None = None

    def reset(self) -> None:
        self._samples.clear()
        self._ema_rate = 0.0
        self._first_sample_ts = None

    def add_sample(self, byte_count: int, now: float | None = None) -> None:
        if byte_count <= 0:
            return
        ts = time.monotonic() if now is None else now
        if self._first_sample_ts is None:
            self._first_sample_ts = ts
        if self._samples and (ts - self._samples[-1][0]) < self.BUCKET_SECONDS:
            prev_ts, prev_bytes = self._samples[-1]
            self._samples[-1] = (prev_ts, prev_bytes + int(byte_count))
        else:
            self._samples.append((ts, int(byte_count)))
        cutoff = ts - self.window_seconds
        while self._samples and self._samples[0][0] < cutoff:
            self._samples.popleft()

    def average(self, now: float | None = None) -> float:
        ts = time.monotonic() if now is None else now
        cutoff = ts - self.window_seconds
        while self._samples and self._samples[0][0] < cutoff:
            self._samples.popleft()
        if not self._samples:
            self._ema_rate = 0.0
            return 0.0
        first_ts = self._samples[0][0]
        span = max(0.15, ts - first_ts)
        total_bytes = sum(b for _, b in self._samples)
        window_rate = float(total_bytes) / span
        if self._ema_rate <= 0.0 or window_rate >= self._ema_rate:
            self._ema_rate = window_rate
        else:
            self._ema_rate = (0.75 * window_rate) + (0.25 * self._ema_rate)
        return self._ema_rate


class SpeedLimiter:
    """Asynchronous token-bucket rate limiter with lock-free parallel sleep pacing."""

    def __init__(self, max_bytes_per_sec: int = 0) -> None:
        self._max_bytes_per_sec = max(0, max_bytes_per_sec)
        self._tokens = float(self._max_bytes_per_sec)
        self._last_check = time.monotonic()
        self._lock = asyncio.Lock()

    @property
    def max_bytes_per_sec(self) -> int:
        return self._max_bytes_per_sec

    def set_limit(self, max_bytes_per_sec: int) -> None:
        self._max_bytes_per_sec = max(0, int(max_bytes_per_sec))
        self._tokens = float(self._max_bytes_per_sec)
        self._last_check = time.monotonic()

    async def consume(self, byte_count: int) -> None:
        """Wait if necessary to enforce the global bandwidth limit without serializing sleepers."""
        if self._max_bytes_per_sec <= 0 or byte_count <= 0:
            return
        wait_time = 0.0
        async with self._lock:
            rate = float(self._max_bytes_per_sec)
            if rate <= 0:
                return
            now = time.monotonic()
            elapsed = max(0.0, now - self._last_check)
            self._last_check = now
            self._tokens = min(rate, self._tokens + elapsed * rate)
            if self._tokens >= byte_count:
                self._tokens -= byte_count
            else:
                deficit = byte_count - self._tokens
                wait_time = min(2.0, deficit / rate)
                self._tokens = -deficit
        if wait_time > 0:
            await asyncio.sleep(wait_time)

