"""Video and audio extraction and downloading powered by yt-dlp and FFmpeg."""

from __future__ import annotations

import asyncio
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Awaitable, Callable

import aiohttp
import yt_dlp
from yt_dlp.utils import DownloadCancelled

from backend.core.models import (
    AppSettings,
    DownloadItem,
    DownloadStatus,
    MediaFormatItem,
    MediaInfo,
    SegmentState,
    SegmentStatus,
    utc_now_iso,
)
from backend.database.db import Database
from backend.utils.logger import get_logger
from backend.utils.network import SpeedMonitor, parse_content_range
from backend.utils.organizer import sanitize_filename

logger = get_logger("media_extractor")

ProgressCallback = Callable[[DownloadItem], Awaitable[None]]

_CACHED_FFMPEG_PATH: str | None = None
_FFMPEG_PROBED: bool = False

KNOWN_MEDIA_HOST_PATTERNS = re.compile(
    r"(?i)(youtube\.com|youtu\.be|vimeo\.com|dailymotion\.com|twitch\.tv|"
    r"tiktok\.com|soundcloud\.com|twitter\.com|x\.com|facebook\.com/watch|"
    r"instagram\.com/(reel|p)|bilibili\.com|bandcamp\.com|\.m3u8(\?|$)|\.mpd(\?|$))"
)


def is_likely_media_url(url: str) -> bool:
    """Return True if the URL matches known streaming platforms or HLS/DASH manifests."""
    return bool(KNOWN_MEDIA_HOST_PATTERNS.search(url))


def get_ffmpeg_path() -> str | None:
    """Return path to ffmpeg executable from bundled engine, system PATH, Homebrew, or imageio-ffmpeg."""
    global _CACHED_FFMPEG_PATH, _FFMPEG_PROBED
    if _FFMPEG_PROBED and _CACHED_FFMPEG_PATH and Path(_CACHED_FFMPEG_PATH).exists():
        return _CACHED_FFMPEG_PATH

    ffmpeg_names = ("ffmpeg.exe", "ffmpeg") if sys.platform == "win32" else ("ffmpeg", "ffmpeg.exe")
    resolved: str | None = None
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        meipass = Path(getattr(sys, "_MEIPASS", exe_dir))
        search_dirs = (exe_dir, exe_dir / "_internal", meipass)
        for s_dir in search_dirs:
            for name in ffmpeg_names:
                candidate = s_dir / name
                if candidate.exists():
                    if sys.platform != "win32":
                        try:
                            candidate.chmod(candidate.stat().st_mode | 0o111)
                        except OSError:
                            pass
                    resolved = str(candidate)
                    break
            if resolved:
                break

    if not resolved:
        sys_ffmpeg = shutil.which("ffmpeg")
        if sys_ffmpeg:
            resolved = sys_ffmpeg

    if not resolved and sys.platform == "darwin":
        for mac_candidate in (Path("/opt/homebrew/bin/ffmpeg"), Path("/usr/local/bin/ffmpeg")):
            if mac_candidate.exists():
                resolved = str(mac_candidate)
                break

    if not resolved:
        try:
            import imageio_ffmpeg

            exe = imageio_ffmpeg.get_ffmpeg_exe()
            if exe and Path(exe).exists():
                resolved = str(exe)
        except Exception:
            pass

    _FFMPEG_PROBED = True
    _CACHED_FFMPEG_PATH = resolved
    return resolved


def has_ffmpeg() -> bool:
    """Return True if ffmpeg is available on system PATH or via imageio-ffmpeg."""
    return get_ffmpeg_path() is not None


def _cleanup_partial_files(dest_path: Path) -> None:
    """Remove stale .part, .ytdl, and intermediate fragment files for dest_path."""
    parent = dest_path.parent
    if not parent.exists():
        return
    escaped_stem = glob.escape(dest_path.stem)
    patterns = [
        f"{escaped_stem}{dest_path.suffix}.part*",
        f"{escaped_stem}{dest_path.suffix}.ytdl",
        f"{escaped_stem}.f*",
        f"{escaped_stem}.temp*",
    ]
    for pattern in patterns:
        for p in parent.glob(pattern):
            try:
                if p.is_file():
                    p.unlink(missing_ok=True)
            except OSError:
                pass


class MediaExtractor:
    """Integrates yt-dlp and FFmpeg for media stream inspection and downloading."""

    def __init__(
        self,
        db: Database,
        settings_getter: Callable[[], AppSettings],
        on_progress: ProgressCallback | None = None,
    ) -> None:
        self.db = db
        self.get_settings = settings_getter
        self.on_progress = on_progress
        self._cancel_events: dict[str, asyncio.Event] = {}
        self._pause_reasons: dict[str, str] = {}

    def request_pause(self, download_id: str) -> None:
        self._pause_reasons[download_id] = DownloadStatus.PAUSED.value
        ev = self._cancel_events.get(download_id)
        if ev:
            ev.set()

    def request_cancel(self, download_id: str) -> None:
        self._pause_reasons[download_id] = DownloadStatus.CANCELLED.value
        ev = self._cancel_events.get(download_id)
        if ev:
            ev.set()

    async def extract_formats(self, url: str) -> MediaInfo:
        """Query yt-dlp for available video/audio formats and stream metadata."""
        return await asyncio.to_thread(self._extract_formats_sync, url)

    def _extract_formats_sync(self, url: str) -> MediaInfo:
        settings = self.get_settings()
        temp_root = Path(settings.temp_dir)
        temp_root.mkdir(parents=True, exist_ok=True)
        cache_dir = temp_root / "ytdlp_cache"
        cache_dir.mkdir(parents=True, exist_ok=True)
        ydl_opts: dict[str, Any] = {
            "quiet": True,
            "no_warnings": True,
            "noplaylist": True,
            "extract_flat": False,
            "paths": {
                "home": str(temp_root),
                "temp": str(temp_root),
            },
            "cachedir": str(cache_dir),
        }
        ffmpeg_path = get_ffmpeg_path()
        if ffmpeg_path:
            ydl_opts["ffmpeg_location"] = ffmpeg_path
        if settings.proxy_url:
            ydl_opts["proxy"] = settings.proxy_url

        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=False)
            if not info:
                raise ValueError("Unable to extract media information from URL.")

            if "entries" in info and info["entries"]:
                info = next(iter(info["entries"]))

            title = str(info.get("title") or "video_stream")
            extractor = str(info.get("extractor_key") or info.get("extractor") or "generic")
            duration = info.get("duration")
            thumbnail = info.get("thumbnail")
            uploader = info.get("uploader")
            webpage_url = info.get("webpage_url") or url

            raw_formats = info.get("formats") or []
            parsed_formats: list[MediaFormatItem] = [
                MediaFormatItem(
                    format_id="best",
                    ext="mp4",
                    resolution="Highest Available Quality",
                    vcodec="auto",
                    acodec="auto",
                    format_note="Best Video + Audio (Auto Merge)",
                    stream_type="combined",
                ),
                MediaFormatItem(
                    format_id="bestaudio/best",
                    ext="m4a",
                    resolution="Audio Only",
                    vcodec="none",
                    acodec="best",
                    format_note="Best Audio Track",
                    stream_type="audio_only",
                ),
            ]

            for rf in raw_formats:
                fmt_id = str(rf.get("format_id") or "")
                if not fmt_id:
                    continue
                ext = str(rf.get("ext") or "mp4")
                vcodec = str(rf.get("vcodec") or "none")
                acodec = str(rf.get("acodec") or "none")

                # Skip non-video/audio storyboard/mhtml formats
                if (
                    ext in ("mhtml", "none")
                    or vcodec == "images"
                    or fmt_id.startswith("sb")
                    or (vcodec == "none" and acodec == "none")
                ):
                    continue

                height = rf.get("height")
                width = rf.get("width")
                res = rf.get("resolution") or (
                    f"{width}x{height}"
                    if width and height
                    else "audio only"
                    if vcodec == "none"
                    else "unknown"
                )
                filesize = rf.get("filesize") or rf.get("filesize_approx")
                fps = rf.get("fps")
                tbr = rf.get("tbr")
                note = str(rf.get("format_note") or "")

                if vcodec != "none" and acodec != "none":
                    stream_type = "combined"
                elif vcodec != "none":
                    stream_type = "video_only"
                    if note:
                        note = f"{note} + Audio Merge"
                    else:
                        note = "Auto-merged with Audio"
                else:
                    stream_type = "audio_only"

                parsed_formats.append(
                    MediaFormatItem(
                        format_id=fmt_id,
                        ext=ext,
                        resolution=str(res),
                        fps=float(fps) if fps else None,
                        vcodec=vcodec,
                        acodec=acodec,
                        filesize=int(filesize) if filesize else None,
                        tbr=round(float(tbr), 1) if tbr else None,
                        format_note=note,
                        stream_type=stream_type,
                    )
                )

            return MediaInfo(
                url=url,
                title=title,
                extractor=extractor,
                duration=int(duration) if duration else None,
                thumbnail=thumbnail,
                uploader=uploader,
                webpage_url=webpage_url,
                is_direct_media=(extractor.lower() == "generic"),
                formats=parsed_formats,
            )

    async def execute_media_download(self, item: DownloadItem) -> DownloadItem:
        """Download and optionally merge a media stream via multi-connection HTTP range streaming or yt-dlp + FFmpeg."""
        loop = asyncio.get_running_loop()
        cancel_event = asyncio.Event()
        self._cancel_events[item.id] = cancel_event
        self._pause_reasons.pop(item.id, None)

        try:
            item.status = DownloadStatus.DOWNLOADING.value
            item.error_message = None
            self.db.upsert_download(item)
            await self._emit_progress(item)

            dest_path = Path(item.destination)
            dest_path.parent.mkdir(parents=True, exist_ok=True)

            parallel_ok = False
            try:
                parallel_ok = await self._try_parallel_direct_media_download(
                    item, dest_path, cancel_event
                )
            except DownloadCancelled:
                raise
            except Exception as par_exc:
                logger.debug(
                    "Parallel direct media stream fallback to yt-dlp for %s: %s",
                    item.id,
                    par_exc,
                )
                parallel_ok = False

            if not parallel_ok and not cancel_event.is_set():
                await asyncio.to_thread(
                    self._run_ytdlp_sync,
                    item,
                    dest_path,
                    cancel_event,
                    loop,
                )

            if cancel_event.is_set():
                reason = self._pause_reasons.get(item.id, DownloadStatus.PAUSED.value)
                item.status = reason
                item.speed = 0.0
                item.eta = None
                for seg in item.segments:
                    if seg.status == SegmentStatus.DOWNLOADING.value:
                        seg.status = SegmentStatus.PAUSED.value
                        seg.speed = 0.0
                self.db.upsert_download(item)
                await self._emit_progress(item)
                return item

            # Update final size if output file exists
            final_path = Path(item.destination)
            if final_path.exists():
                item.total_size = final_path.stat().st_size
                item.downloaded_size = item.total_size

            item.status = DownloadStatus.COMPLETED.value
            item.completed_at = utc_now_iso()
            item.speed = 0.0
            item.eta = 0
            for seg in item.segments:
                seg.downloaded_bytes = seg.total_bytes
                seg.status = SegmentStatus.COMPLETED.value
                seg.speed = 0.0
            self.db.upsert_download(item)
            await self._emit_progress(item)
            return item

        except DownloadCancelled:
            reason = self._pause_reasons.get(item.id, DownloadStatus.PAUSED.value)
            item.status = reason
            item.speed = 0.0
            item.eta = None
            for seg in item.segments:
                if seg.status == SegmentStatus.DOWNLOADING.value:
                    seg.status = SegmentStatus.PAUSED.value
                    seg.speed = 0.0
            self.db.upsert_download(item)
            await self._emit_progress(item)
            return item
        except Exception as exc:
            logger.error("Media download %s failed: %s", item.id, exc)
            item.status = DownloadStatus.FAILED.value
            item.error_message = str(exc)
            item.speed = 0.0
            item.eta = None
            self.db.upsert_download(item)
            await self._emit_progress(item)
            return item
        finally:
            self._cancel_events.pop(item.id, None)

    async def _try_parallel_direct_media_download(
        self,
        item: DownloadItem,
        dest_path: Path,
        cancel_event: asyncio.Event,
    ) -> bool:
        """Accelerate direct HTTP/HTTPS media streams (e.g. YouTube DASH 4K/1080p) using 8-16 parallel HTTP Range connections."""
        settings = self.get_settings()
        ffmpeg_path = get_ffmpeg_path()
        ffmpeg_present = ffmpeg_path is not None

        is_audio_only = (
            item.category == "Music"
            or item.format_id == "bestaudio/best"
            or dest_path.suffix.lower() in (".m4a", ".mp3", ".opus", ".ogg", ".wav", ".flac", ".aac")
        )
        fmt_spec = self._build_format_selector(item.format_id, is_audio_only, ffmpeg_present)

        temp_root = Path(settings.temp_dir)
        temp_root.mkdir(parents=True, exist_ok=True)
        cache_dir = temp_root / "ytdlp_cache"
        cache_dir.mkdir(parents=True, exist_ok=True)

        def _extract_stream_info() -> dict[str, Any] | None:
            opts: dict[str, Any] = {
                "format": fmt_spec,
                "noplaylist": True,
                "quiet": True,
                "no_warnings": True,
                "cachedir": str(cache_dir),
            }
            if settings.proxy_url:
                opts["proxy"] = settings.proxy_url
            with yt_dlp.YoutubeDL(opts) as ydl:
                return ydl.extract_info(item.url, download=False)

        info = await asyncio.to_thread(_extract_stream_info)
        if not info or cancel_event.is_set():
            return False

        raw_streams = info.get("requested_formats") or [info]
        if not raw_streams or len(raw_streams) > 2:
            return False
        if len(raw_streams) > 1 and not ffmpeg_present:
            return False

        for s in raw_streams:
            proto = str(s.get("protocol") or "").lower()
            if proto not in ("http", "https") or s.get("fragments") or not s.get("url"):
                return False

        num_conns = max(8, min(16, int(item.connections or 8)))
        proxy = settings.proxy_url or None
        connector = aiohttp.TCPConnector(
            limit=num_conns * 2,
            limit_per_host=num_conns * 2,
            ttl_dns_cache=300,
            use_dns_cache=True,
            keepalive_timeout=60.0,
            ssl=False,
        )
        timeout = aiohttp.ClientTimeout(total=None, sock_connect=15.0, sock_read=30.0)

        parts_dir = temp_root / f"media_{item.id}"
        parts_dir.mkdir(parents=True, exist_ok=True)

        async with aiohttp.ClientSession(
            connector=connector,
            timeout=timeout,
            read_bufsize=2 * 1024 * 1024,
        ) as session:
            stream_specs: list[dict[str, Any]] = []
            for idx, s in enumerate(raw_streams):
                s_url = str(s["url"])
                s_headers = {str(k): str(v) for k, v in (s.get("http_headers") or {}).items() if v}
                s_headers.setdefault("User-Agent", settings.user_agent)
                s_headers["Accept-Encoding"] = "identity"
                probe_headers = dict(s_headers)
                probe_headers["Range"] = "bytes=0-0"

                async with session.get(
                    s_url, headers=probe_headers, allow_redirects=True, proxy=proxy
                ) as resp:
                    if resp.status != 206:
                        return False
                    cr = parse_content_range(resp.headers.get("Content-Range"))
                    s_total = cr[2] if (cr and cr[2] is not None) else 0
                    if s_total <= 0:
                        s_total = int(s.get("filesize") or 0)
                    if s_total <= 0:
                        return False

                ext = str(s.get("ext") or ("m4a" if idx == 1 else "mp4")).lstrip(".")
                fmt_id = sanitize_filename(str(s.get("format_id") or idx))
                stream_specs.append(
                    {
                        "index": idx,
                        "url": s_url,
                        "headers": s_headers,
                        "size": s_total,
                        "ext": ext,
                        "part_path": parts_dir / f"stream_{idx}_{fmt_id}.{ext}.part",
                        "done_path": parts_dir / f"stream_{idx}_{fmt_id}.{ext}",
                        "meta_path": parts_dir / f"stream_{idx}_{fmt_id}.blocks.json",
                    }
                )

            grand_total = sum(sp["size"] for sp in stream_specs)
            item.total_size = grand_total
            item.supports_range = True

            # Initialize visual segments for the UI segment bar
            seg_chunk = max(1, grand_total // num_conns)
            item.segments = [
                SegmentState(
                    download_id=item.id,
                    index=i,
                    start_byte=i * seg_chunk,
                    end_byte=(grand_total - 1) if i == num_conns - 1 else ((i + 1) * seg_chunk - 1),
                    downloaded_bytes=0,
                    status=SegmentStatus.PENDING.value,
                    temp_path=f"media_conn_{i}",
                )
                for i in range(num_conns)
            ]

            block_size = 2 * 1024 * 1024  # 2 MiB parallel range blocks
            speed_monitor = SpeedMonitor(window_seconds=4.0)
            completed_prior_streams = 0

            for sp in stream_specs:
                s_size = int(sp["size"])
                done_path: Path = sp["done_path"]
                part_path: Path = sp["part_path"]
                meta_path: Path = sp["meta_path"]

                if done_path.exists() and done_path.stat().st_size == s_size:
                    completed_prior_streams += s_size
                    continue

                total_blocks = (s_size + block_size - 1) // block_size
                completed_blocks: set[int] = set()
                if part_path.exists() and meta_path.exists():
                    try:
                        meta = json.loads(meta_path.read_text(encoding="utf-8"))
                        if int(meta.get("size") or 0) == s_size:
                            completed_blocks = {
                                int(b) for b in (meta.get("blocks") or []) if 0 <= int(b) < total_blocks
                            }
                    except Exception:
                        completed_blocks = set()

                if not part_path.exists() or not completed_blocks:
                    with part_path.open("wb") as f:
                        f.truncate(s_size)

                def _block_bytes(b_idx: int) -> int:
                    start_b = b_idx * block_size
                    end_b = min(s_size - 1, start_b + block_size - 1)
                    return max(0, end_b - start_b + 1)

                stream_done_bytes = sum(_block_bytes(b) for b in completed_blocks)
                in_flight_bytes = [0] * num_conns
                worker_speeds = [0.0] * num_conns
                file_lock = asyncio.Lock()

                block_queue: asyncio.Queue[int] = asyncio.Queue()
                for b_idx in range(total_blocks):
                    if b_idx not in completed_blocks:
                        block_queue.put_nowait(b_idx)

                stream_finished = asyncio.Event()

                async def _range_worker(w_id: int) -> None:
                    nonlocal stream_done_bytes
                    while not cancel_event.is_set():
                        try:
                            b_idx = block_queue.get_nowait()
                        except asyncio.QueueEmpty:
                            worker_speeds[w_id] = 0.0
                            in_flight_bytes[w_id] = 0
                            return

                        start_b = b_idx * block_size
                        end_b = min(s_size - 1, start_b + block_size - 1)
                        expected_len = end_b - start_b + 1
                        req_headers = dict(sp["headers"])
                        req_headers["Range"] = f"bytes={start_b}-{end_b}"

                        max_attempts = max(4, item.max_retries)
                        for attempt in range(1, max_attempts + 1):
                            if cancel_event.is_set():
                                return
                            in_flight_bytes[w_id] = 0
                            buf = bytearray()
                            w_start = time.monotonic()
                            w_bytes = 0
                            try:
                                async with session.get(
                                    sp["url"],
                                    headers=req_headers,
                                    allow_redirects=True,
                                    proxy=proxy,
                                ) as resp:
                                    if resp.status not in (200, 206):
                                        raise RuntimeError(f"HTTP {resp.status} on range {start_b}-{end_b}")
                                    async for chunk in resp.content.iter_chunked(256 * 1024):
                                        if cancel_event.is_set():
                                            in_flight_bytes[w_id] = 0
                                            worker_speeds[w_id] = 0.0
                                            return
                                        if not chunk:
                                            continue
                                        buf.extend(chunk)
                                        c_len = len(chunk)
                                        in_flight_bytes[w_id] = len(buf)
                                        w_bytes += c_len
                                        now = time.monotonic()
                                        speed_monitor.add_sample(c_len, now)
                                        el = now - w_start
                                        if el >= 0.05:
                                            inst_r = w_bytes / el
                                            worker_speeds[w_id] = (
                                                inst_r
                                                if inst_r >= worker_speeds[w_id]
                                                else (0.75 * inst_r + 0.25 * worker_speeds[w_id])
                                            )
                                            w_start = now
                                            w_bytes = 0

                                if len(buf) != expected_len:
                                    raise RuntimeError(
                                        f"Short range read: got {len(buf)} of {expected_len} bytes"
                                    )

                                async with file_lock:
                                    with part_path.open("r+b") as pf:
                                        pf.seek(start_b)
                                        pf.write(buf)
                                    completed_blocks.add(b_idx)
                                    stream_done_bytes += expected_len
                                    in_flight_bytes[w_id] = 0
                                    if len(completed_blocks) % 4 == 0 or len(completed_blocks) == total_blocks:
                                        meta_path.write_text(
                                            json.dumps(
                                                {"size": s_size, "blocks": sorted(completed_blocks)}
                                            ),
                                            encoding="utf-8",
                                        )
                                break
                            except Exception as w_exc:
                                in_flight_bytes[w_id] = 0
                                worker_speeds[w_id] = 0.0
                                if cancel_event.is_set():
                                    return
                                if attempt >= max_attempts:
                                    raise w_exc
                                await asyncio.sleep(min(5.0, 0.5 * attempt))

                async def _progress_reporter() -> None:
                    last_db = time.monotonic()
                    while not stream_finished.is_set() and not cancel_event.is_set():
                        await asyncio.sleep(0.25)
                        now = time.monotonic()
                        current_total_dl = min(
                            grand_total,
                            completed_prior_streams + stream_done_bytes + sum(in_flight_bytes),
                        )
                        item.downloaded_size = max(item.downloaded_size, current_total_dl)
                        inst_sum = sum(worker_speeds)
                        avg_s = speed_monitor.average(now)
                        item.speed = max(avg_s, inst_sum)
                        if item.speed > 1 and grand_total > item.downloaded_size:
                            item.eta = int((grand_total - item.downloaded_size) / item.speed)
                        else:
                            item.eta = None

                        ratio = min(1.0, item.downloaded_size / float(max(1, grand_total)))
                        for idx_s, seg in enumerate(item.segments):
                            seg_t = seg.total_bytes
                            seg.downloaded_bytes = int(seg_t * ratio)
                            seg.speed = worker_speeds[idx_s] if idx_s < len(worker_speeds) else 0.0
                            seg.status = (
                                SegmentStatus.COMPLETED.value
                                if ratio >= 1.0
                                else SegmentStatus.DOWNLOADING.value
                            )

                        if (now - last_db) >= 1.5:
                            last_db = now
                            await asyncio.to_thread(self.db.upsert_download, item)
                        await self._emit_progress(item)

                reporter_task = asyncio.create_task(_progress_reporter())
                try:
                    await asyncio.gather(*(_range_worker(i) for i in range(num_conns)))
                finally:
                    stream_finished.set()
                    reporter_task.cancel()
                    await asyncio.gather(reporter_task, return_exceptions=True)

                if cancel_event.is_set():
                    meta_path.write_text(
                        json.dumps({"size": s_size, "blocks": sorted(completed_blocks)}),
                        encoding="utf-8",
                    )
                    raise DownloadCancelled("Download paused or cancelled by user.")

                meta_path.unlink(missing_ok=True)
                if done_path.exists():
                    done_path.unlink(missing_ok=True)
                os.replace(part_path, done_path)
                completed_prior_streams += s_size

        # Assemble / Mux final output
        item.status = DownloadStatus.ASSEMBLING.value
        item.speed = 0.0
        item.eta = 0
        self.db.upsert_download(item)
        await self._emit_progress(item)

        if len(stream_specs) == 1:
            single_done: Path = stream_specs[0]["done_path"]
            if dest_path.exists():
                dest_path.unlink(missing_ok=True)
            os.replace(single_done, dest_path)
        else:
            video_done: Path = stream_specs[0]["done_path"]
            audio_done: Path = stream_specs[1]["done_path"]
            temp_muxed = dest_path.with_suffix(dest_path.suffix + ".muxing.mp4")
            target_ext = dest_path.suffix.lstrip(".").lower()
            audio_codec = "aac" if target_ext == "mp4" else "copy"
            cmd = [
                str(ffmpeg_path),
                "-y",
                "-i",
                str(video_done),
                "-i",
                str(audio_done),
                "-c:v",
                "copy",
                "-c:a",
                audio_codec,
                "-movflags",
                "+faststart",
                str(temp_muxed),
            ]
            creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
            proc = await asyncio.to_thread(
                subprocess.run,
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                creationflags=creationflags,
            )
            if proc.returncode != 0 or not temp_muxed.exists():
                err_out = proc.stderr.decode("utf-8", errors="replace")[-400:]
                raise RuntimeError(f"FFmpeg muxing failed: {err_out}")
            if dest_path.exists():
                dest_path.unlink(missing_ok=True)
            os.replace(temp_muxed, dest_path)

        shutil.rmtree(parts_dir, ignore_errors=True)
        return True

    @staticmethod
    def _build_format_selector(raw_format_id: str | None, is_audio_only: bool, ffmpeg_present: bool) -> str:
        """Construct a yt-dlp format selector that guarantees audio is included for video downloads."""
        fmt_spec = (raw_format_id or "best").strip()
        if is_audio_only or fmt_spec == "bestaudio/best":
            if fmt_spec in ("best", "bestaudio/best"):
                return "bestaudio[ext=m4a]/bestaudio/best"
            return f"{fmt_spec}/bestaudio[ext=m4a]/bestaudio/best"

        if fmt_spec == "best":
            if ffmpeg_present:
                return (
                    "bestvideo[ext=mp4]+bestaudio[ext=m4a]/"
                    "bestvideo+bestaudio[ext=m4a]/"
                    "bestvideo+bestaudio/"
                    "best[vcodec!=none][acodec!=none]/best"
                )
            return "best[vcodec!=none][acodec!=none]/best"

        if "+" in fmt_spec:
            return fmt_spec

        if ffmpeg_present:
            # 1) If chosen format_id already has audio (acodec!=none), use it directly.
            # 2) If chosen format_id is video-only (DASH), merge it with AAC (m4a) audio or bestaudio.
            # 3) Fall back to best combined stream with video+audio.
            return (
                f"{fmt_spec}[acodec!=none]/"
                f"{fmt_spec}+bestaudio[ext=m4a]/"
                f"{fmt_spec}+bestaudio/"
                f"bestvideo[ext=mp4]+bestaudio[ext=m4a]/"
                f"best[vcodec!=none][acodec!=none]/best"
            )

        return f"{fmt_spec}[acodec!=none]/best[vcodec!=none][acodec!=none]/best"

    def _run_ytdlp_sync(
        self,
        item: DownloadItem,
        dest_path: Path,
        cancel_event: asyncio.Event,
        loop: asyncio.AbstractEventLoop,
    ) -> None:
        settings = self.get_settings()
        ffmpeg_path = get_ffmpeg_path()
        ffmpeg_present = ffmpeg_path is not None

        is_audio_only = (
            item.category == "Music"
            or item.format_id == "bestaudio/best"
            or dest_path.suffix.lower() in (".m4a", ".mp3", ".opus", ".ogg", ".wav", ".flac", ".aac")
        )
        fmt_spec = self._build_format_selector(item.format_id, is_audio_only, ffmpeg_present)

        # If starting fresh (downloaded_size == 0), clean up any stale .part/.ytdl files that can cause HTTP 416
        if item.downloaded_size == 0:
            _cleanup_partial_files(dest_path)

        speed_monitor = SpeedMonitor(window_seconds=4.0)
        completed_streams_bytes = 0
        prev_stream_downloaded = 0
        last_ui_emit = 0.0
        last_db_save = 0.0

        def progress_hook(d: dict[str, Any]) -> None:
            nonlocal completed_streams_bytes, prev_stream_downloaded, last_ui_emit, last_db_save
            if cancel_event.is_set():
                raise DownloadCancelled("Download paused or cancelled by user.")

            status = d.get("status")
            if status == "downloading":
                now = time.monotonic()
                downloaded = int(d.get("downloaded_bytes") or 0)
                total = int(d.get("total_bytes") or d.get("total_bytes_estimate") or item.total_size or 0)
                raw_speed = float(d.get("speed") or 0.0)
                eta = d.get("eta")

                if downloaded < prev_stream_downloaded:
                    completed_streams_bytes += prev_stream_downloaded
                    prev_stream_downloaded = 0

                delta = max(0, downloaded - prev_stream_downloaded)
                if downloaded > prev_stream_downloaded:
                    prev_stream_downloaded = downloaded
                if delta > 0:
                    speed_monitor.add_sample(delta, now)

                mon_speed = speed_monitor.average(now)
                smoothed_speed = max(raw_speed, mon_speed)

                item.downloaded_size = max(item.downloaded_size, completed_streams_bytes + downloaded)
                if total > 0:
                    item.total_size = max(item.total_size, completed_streams_bytes + total)
                item.speed = smoothed_speed
                if eta is not None:
                    item.eta = int(eta)
                elif item.speed > 1 and item.total_size > item.downloaded_size:
                    item.eta = int((item.total_size - item.downloaded_size) / item.speed)

                if (now - last_db_save) >= 1.5:
                    last_db_save = now
                    self.db.upsert_download(item)

                if self.on_progress and (now - last_ui_emit) >= 0.25:
                    last_ui_emit = now
                    asyncio.run_coroutine_threadsafe(self._emit_progress(item), loop)
            elif status == "finished":
                item.status = DownloadStatus.ASSEMBLING.value
                item.speed = 0.0
                self.db.upsert_download(item)
                if self.on_progress:
                    asyncio.run_coroutine_threadsafe(self._emit_progress(item), loop)

        def build_opts(
            format_selector: str,
            continue_dl: bool = True,
            no_part: bool = False,
            overwrite: bool = False,
            concurrent_fragments: int = max(8, min(16, int(item.connections or 8))),
        ) -> dict[str, Any]:
            temp_root = Path(settings.temp_dir)
            temp_root.mkdir(parents=True, exist_ok=True)
            cache_dir = temp_root / "ytdlp_cache"
            cache_dir.mkdir(parents=True, exist_ok=True)
            dest_parent = dest_path.parent
            dest_parent.mkdir(parents=True, exist_ok=True)
            opts: dict[str, Any] = {
                "format": format_selector,
                "outtmpl": {"default": dest_path.name},
                "paths": {
                    "home": str(dest_parent),
                    "temp": str(dest_parent),
                },
                "cachedir": str(cache_dir),
                "continuedl": continue_dl,
                "nopart": no_part,
                "overwrites": overwrite,
                "noplaylist": True,
                "quiet": True,
                "no_warnings": True,
                "retries": max(3, item.max_retries),
                "fragment_retries": max(3, item.max_retries),
                "concurrent_fragment_downloads": concurrent_fragments,
                "progress_hooks": [progress_hook],
            }
            if ffmpeg_path:
                opts["ffmpeg_location"] = ffmpeg_path
            if settings.speed_limit_kbps > 0:
                opts["ratelimit"] = settings.speed_limit_kbps * 1024
            if settings.proxy_url:
                opts["proxy"] = settings.proxy_url
            if ffmpeg_present and not is_audio_only:
                target_ext = dest_path.suffix.lstrip(".").lower()
                if target_ext not in ("mp4", "mkv", "webm"):
                    target_ext = "mp4"
                opts["merge_output_format"] = target_ext
                if target_ext == "mp4":
                    # Ensure audio track inside MP4 is AAC so Windows Media Player always plays sound
                    opts["postprocessor_args"] = {
                        "merger": ["-c:v", "copy", "-c:a", "aac"],
                    }
            return opts

        try:
            with yt_dlp.YoutubeDL(build_opts(fmt_spec)) as ydl:
                info = ydl.extract_info(item.url, download=True)
                self._sync_final_filepath(ydl, info, item, dest_path)
        except DownloadCancelled:
            raise
        except Exception as first_exc:
            err_text = str(first_exc)
            is_range_416 = "416" in err_text or "requested range" in err_text.lower()
            if not is_range_416:
                raise

            logger.warning(
                "HTTP 416 Range error on %s (%s); cleaning partial files and retrying without range resume...",
                item.id,
                err_text,
            )
            _cleanup_partial_files(dest_path)
            if dest_path.exists():
                try:
                    dest_path.unlink(missing_ok=True)
                except OSError:
                    pass
            item.downloaded_size = 0

            # Retry 1: same format selector with continuedl=False, overwrites=True, single fragment stream
            try:
                retry_opts = build_opts(
                    fmt_spec,
                    continue_dl=False,
                    no_part=True,
                    overwrite=True,
                    concurrent_fragments=1,
                )
                with yt_dlp.YoutubeDL(retry_opts) as ydl:
                    info = ydl.extract_info(item.url, download=True)
                    self._sync_final_filepath(ydl, info, item, dest_path)
            except DownloadCancelled:
                raise
            except Exception as second_exc:
                if "416" not in str(second_exc) and "requested range" not in str(second_exc).lower():
                    raise
                # Retry 2: if that specific stream ID on the CDN has a broken Content-Length header,
                # fall back to best available video+audio stream
                logger.warning(
                    "Specific format %s still returned HTTP 416; falling back to best video+audio stream.",
                    item.format_id,
                )
                _cleanup_partial_files(dest_path)
                fallback_fmt = self._build_format_selector("best", is_audio_only, ffmpeg_present)
                fallback_opts = build_opts(
                    fallback_fmt,
                    continue_dl=False,
                    no_part=True,
                    overwrite=True,
                    concurrent_fragments=1,
                )
                with yt_dlp.YoutubeDL(fallback_opts) as ydl:
                    info = ydl.extract_info(item.url, download=True)
                    self._sync_final_filepath(ydl, info, item, dest_path)

    @staticmethod
    def _sync_final_filepath(
        ydl: yt_dlp.YoutubeDL,
        info: dict[str, Any] | None,
        item: DownloadItem,
        dest_path: Path,
    ) -> None:
        if dest_path.exists():
            return
        if info:
            actual_file = Path(ydl.prepare_filename(info))
            if actual_file.exists():
                item.destination = str(actual_file)
                item.filename = sanitize_filename(actual_file.name)
                return
            for suffix in (".mp4", ".mkv", ".webm", ".m4a", ".mp3"):
                candidate = dest_path.with_suffix(suffix)
                if candidate.exists():
                    item.destination = str(candidate)
                    item.filename = sanitize_filename(candidate.name)
                    return

    async def _emit_progress(self, item: DownloadItem) -> None:
        if self.on_progress is not None:
            try:
                await self.on_progress(item)
            except Exception as exc:
                logger.debug("Media progress callback error: %s", exc)
