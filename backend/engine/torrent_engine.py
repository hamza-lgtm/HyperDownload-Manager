"""BitTorrent and Magnet link download engine powered by bundled libtorrent."""

from __future__ import annotations

import asyncio
import os
import sys
import time
from pathlib import Path
from typing import Any, Awaitable, Callable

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
    SpeedMonitor,
    infer_torrent_category,
    is_magnet_url,
    parse_magnet_metadata,
)
from backend.utils.organizer import sanitize_filename

logger = get_logger("torrent_engine")

ProgressCallback = Callable[[DownloadItem], Awaitable[None]]

DEFAULT_PUBLIC_TRACKERS = [
    "udp://tracker.opentrackr.org:1337/announce",
    "http://tracker.opentrackr.org:1337/announce",
    "udp://open.stealth.si:80/announce",
    "udp://tracker.torrent.eu.org:451/announce",
    "udp://exodus.desync.com:6969/announce",
    "udp://open.demonii.com:1337/announce",
    "udp://tracker.openbittorrent.com:6969/announce",
    "http://tracker.openbittorrent.com:80/announce",
    "udp://uploads.gamecoast.net:6969/announce",
    "udp://tracker.skyts.net:6969/announce",
    "udp://tracker.Tiny-VPS.com:6969/announce",
    "udp://tracker.moeking.me:6969/announce",
    "udp://opentracker.io:6969/announce",
    "udp://tracker.dler.org:6969/announce",
    "https://tracker.tamersunion.org:443/announce",
    "https://tracker.renfei.net:443/announce",
    "https://tracker.gbitt.info:443/announce",
]

LIVE_TRACKERS_URLS = [
    "https://cf.trackerslist.com/best.txt",
    "https://raw.githubusercontent.com/ngosang/trackerslist/master/trackers_best.txt",
]

DEAD_TRACKER_SUBSTRINGS = (
    "rarbg.to",
    "rarbg.me",
    "coppersurfer.tk",
    "leechers-paradise.org",
    "pirateparty.gr",
    "internetwarriors.net",
    "arenabg.com",
    "cyberia.is",
    "opentracker.i2p.rocks",
)

DHT_BOOTSTRAP_NODES = (
    "dht.libtorrent.org:25401,"
    "dht.transmissionbt.com:6881,"
    "router.bt.ouinet.work:6881,"
    "router.bittorrent.com:6881,"
    "router.utorrent.com:6881,"
    "dht.aelitis.com:6881"
)


_LIBTORRENT_MODULE: Any = None
_DLL_DIRS_REGISTERED: bool = False


def _import_libtorrent() -> Any:
    """Import libtorrent after registering bundled DLL directories once on Windows."""
    global _LIBTORRENT_MODULE, _DLL_DIRS_REGISTERED
    if _LIBTORRENT_MODULE is not None:
        return _LIBTORRENT_MODULE

    if not _DLL_DIRS_REGISTERED and sys.platform == "win32" and hasattr(os, "add_dll_directory"):
        _DLL_DIRS_REGISTERED = True
        candidates = [
            Path(sys.executable).resolve().parent,
            Path(sys.executable).resolve().parent / "_internal",
            Path(sys.executable).resolve().parent / "_internal" / "libtorrent",
        ]
        for candidate in candidates:
            if candidate.exists():
                try:
                    os.add_dll_directory(str(candidate))
                except OSError:
                    pass
    import libtorrent as lt

    _LIBTORRENT_MODULE = lt
    return lt


def has_libtorrent() -> bool:
    """Return True if the bundled libtorrent engine is available."""
    try:
        _import_libtorrent()
        return True
    except Exception as exc:
        logger.warning("libtorrent is not available: %s", exc)
        return False


class TorrentDownloadEngine:
    """Manages BitTorrent and Magnet link downloads with DHT, PEX, LSD, and piece-map visualization."""

    def __init__(
        self,
        db: Database,
        settings_getter: Callable[[], AppSettings],
        on_progress: ProgressCallback | None = None,
    ) -> None:
        self.db = db
        self.get_settings = settings_getter
        self.on_progress = on_progress
        self._session: Any = None
        self._pause_flags: set[str] = set()
        self._cancel_flags: set[str] = set()
        self._active_handles: dict[str, Any] = {}
        self._cached_live_trackers: list[str] = []
        self._last_tracker_fetch: float = 0.0
        self._tracker_refresh_task: asyncio.Task[None] | None = None
        self._resume_files: dict[str, Path] = {}
        self._flushed_handles: set[str] = set()

    def _get_session_state_path(self) -> Path:
        settings = self.get_settings()
        base = Path(settings.temp_dir)
        base.mkdir(parents=True, exist_ok=True)
        return base / "dht_session.state"

    def save_session_state(self) -> None:
        """Persist libtorrent DHT routing table and session state (like qBittorrent's SessionImpl)."""
        if self._session is None:
            return
        try:
            lt = _import_libtorrent()
            state_path = self._get_session_state_path()
            buf = bytes(lt.write_session_params_buf(self._session.session_state()))
            if buf:
                tmp_path = state_path.with_suffix(".state.tmp")
                tmp_path.write_bytes(buf)
                os.replace(tmp_path, state_path)
        except Exception as exc:
            logger.debug("Could not persist DHT/session state: %s", exc)

    def shutdown(self) -> None:
        """Persist DHT state and cleanly release session resources."""
        if self._tracker_refresh_task is not None and not self._tracker_refresh_task.done():
            self._tracker_refresh_task.cancel()
        self.save_session_state()

    async def _refresh_live_trackers_background(self) -> None:
        """Fetch live best trackers in the background without blocking torrent startup, then inject into active handles."""
        timeout = aiohttp.ClientTimeout(total=3.0)
        for list_url in LIVE_TRACKERS_URLS:
            try:
                async with aiohttp.ClientSession(timeout=timeout) as client:
                    async with client.get(list_url) as resp:
                        if resp.status == 200:
                            text = await resp.text()
                            parsed = [
                                line.strip()
                                for line in text.splitlines()
                                if line.strip() and line.strip().startswith(("udp://", "http://", "https://"))
                            ]
                            if parsed:
                                self._cached_live_trackers = parsed[:30]
                                for handle in list(self._active_handles.values()):
                                    try:
                                        if handle is not None and handle.is_valid():
                                            existing = {
                                                getattr(t, "url", "")
                                                for t in (handle.trackers() or [])
                                            }
                                            for tr in self._cached_live_trackers:
                                                if tr not in existing:
                                                    handle.add_tracker({"url": tr, "tier": 0})
                                    except Exception:
                                        pass
                                break
            except Exception:
                continue

    async def _get_optimized_trackers(self, magnet_trackers: list[str]) -> list[str]:
        """Return verified public trackers + cached live trackers + pruned magnet trackers with zero startup blocking."""
        now = time.monotonic()
        if not self._cached_live_trackers or (now - self._last_tracker_fetch) > 21600:
            self._last_tracker_fetch = now
            if self._tracker_refresh_task is None or self._tracker_refresh_task.done():
                try:
                    self._tracker_refresh_task = asyncio.create_task(self._refresh_live_trackers_background())
                except RuntimeError:
                    pass

        cleaned_magnet_trackers = [
            tr
            for tr in magnet_trackers
            if tr and not any(dead in tr.lower() for dead in DEAD_TRACKER_SUBSTRINGS)
        ]

        # Put fast verified public trackers first, then live trackers, then remaining magnet trackers
        combined = DEFAULT_PUBLIC_TRACKERS + self._cached_live_trackers + cleaned_magnet_trackers
        return list(dict.fromkeys(combined))

    def _build_settings_pack(self) -> dict[str, Any]:
        """Construct qBittorrent SessionImpl-inspired libtorrent 2.1 settings_pack."""
        lt = _import_libtorrent()
        cpu_cores = os.cpu_count() or 4
        settings_pack: dict[str, Any] = lt.high_performance_seed()
        alert_mask = (
            int(lt.alert_category.error)
            | int(lt.alert_category.status)
            | int(lt.alert_category.storage)
            | int(lt.alert_category.tracker)
            | int(lt.alert_category.performance_warning)
        )
        settings_pack.update(
            {
                "listen_interfaces": "0.0.0.0:0,[::]:0",
                "enable_dht": True,
                "enable_lsd": True,
                "enable_upnp": False,
                "enable_natpmp": False,
                "dht_bootstrap_nodes": DHT_BOOTSTRAP_NODES,
                "alert_mask": alert_mask,
                # Announce to ALL trackers in parallel instead of waiting sequentially on slow/dead trackers
                "announce_to_all_trackers": True,
                "announce_to_all_tiers": True,
                "max_concurrent_http_announces": 75,
                "stop_tracker_timeout": 2,
                # qBittorrent congestion & unchoke algorithms: prefer_tcp prevents uTP delay from throttling TCP
                "choking_algorithm": int(lt.choking_algorithm_t.rate_based_choker),
                "seed_choking_algorithm": int(lt.seed_choking_algorithm_t.fastest_upload),
                "mixed_mode_algorithm": int(lt.bandwidth_mixed_algo_t.prefer_tcp),
                "suggest_mode": int(lt.suggest_mode_t.suggest_read_cache),
                # Piece extent affinity (4 MiB contiguous extents) + write coalescing to eliminate disk fragmentation
                "piece_extent_affinity": True,
                "coalesce_reads": True,
                "coalesce_writes": True,
                # Peer discovery & turnover (prune slowest 4% of peers every 300s when at 90% capacity)
                "torrent_connect_boost": 255,
                "connection_speed": 300,
                "connections_limit": 500,
                "unchoke_slots_limit": 32,
                "peer_turnover": 4,
                "peer_turnover_cutoff": 90,
                "peer_turnover_interval": 300,
                "active_downloads": 16,
                "active_seeds": 4,
                "active_limit": 32,
                # Deep block pipeline & multi-threaded SHA piece hashing to saturate high-bandwidth peers
                "max_out_request_queue": 1500,
                "max_allowed_in_request_queue": 2000,
                "request_queue_time": 3,
                "whole_pieces_threshold": 20,
                "send_buffer_watermark": 3 * 1024 * 1024,
                "send_buffer_low_watermark": 1 * 1024 * 1024,
                "send_buffer_watermark_factor": 150,
                "aio_threads": max(8, cpu_cores),
                "hashing_threads": max(2, cpu_cores // 2),
                "file_pool_size": 500,
                "checking_mem_usage": 1024,
                "max_queued_disk_bytes": 64 * 1024 * 1024,
                # Enable MSE/PE protocol encryption to bypass ISP throttling and reach encrypted peers
                "out_enc_policy": int(lt.enc_policy.pe_enabled),
                "in_enc_policy": int(lt.enc_policy.pe_enabled),
                "allowed_enc_level": int(lt.enc_level.pe_both),
                "prefer_rc4": True,
                "anonymous_mode": False,
                "user_agent": "HyperDownloadManager/1.0 libtorrent/2.1",
            }
        )
        app_settings = self.get_settings()
        if app_settings.speed_limit_kbps > 0:
            settings_pack["download_rate_limit"] = int(app_settings.speed_limit_kbps * 1024)
        return settings_pack

    def _ensure_session(self) -> Any:
        lt = _import_libtorrent()
        if self._session is None:
            settings_pack = self._build_settings_pack()
            state_path = self._get_session_state_path()
            if state_path.exists():
                try:
                    raw_state = state_path.read_bytes()
                    sp = lt.read_session_params(raw_state)
                    sp.settings = settings_pack
                    self._session = lt.session(sp)
                except Exception as exc:
                    logger.debug("Could not restore DHT session state, starting fresh: %s", exc)
                    self._session = None
            if self._session is None:
                self._session = lt.session(settings_pack)
        return self._session

    @staticmethod
    def _apply_first_last_piece_priority(handle: Any, ti: Any) -> int:
        """Prioritize first and last ~1% of pieces (priority 7) like qBittorrent's TorrentImpl::applyFirstLastPiecePriority."""
        if handle is None or ti is None:
            return 0
        num_pieces = int(ti.num_pieces())
        if num_pieces <= 0:
            return 0
        edge_count = max(1, min(32, num_pieces // 100))
        prioritized = 0
        try:
            for p_idx in range(min(edge_count, num_pieces)):
                handle.piece_priority(p_idx, 7)
                prioritized += 1
            for p_idx in range(max(0, num_pieces - edge_count), num_pieces):
                handle.piece_priority(p_idx, 7)
                prioritized += 1
        except Exception as exc:
            logger.debug("Failed to apply first/last piece priority: %s", exc)
        return prioritized

    def _drain_session_alerts(self) -> None:
        """Drain libtorrent alert queue (save_resume_data_alert, cache_flushed_alert, etc.) like qBittorrent's readAlerts."""
        if self._session is None:
            return
        lt = _import_libtorrent()
        try:
            alerts = self._session.pop_alerts()
        except Exception:
            return
        for alert in alerts:
            atype = type(alert).__name__
            if atype == "save_resume_data_alert":
                h = getattr(alert, "handle", None)
                params = getattr(alert, "params", None)
                if h is not None and params is not None:
                    for dl_id, active_h in list(self._active_handles.items()):
                        if active_h == h:
                            r_file = self._resume_files.get(dl_id)
                            if r_file is not None:
                                try:
                                    buf = bytes(lt.write_resume_data_buf(params))
                                    tmp_r = r_file.with_suffix(".fastresume.tmp")
                                    tmp_r.write_bytes(buf)
                                    os.replace(tmp_r, r_file)
                                except Exception:
                                    pass
                            break
            elif atype == "cache_flushed_alert":
                h = getattr(alert, "handle", None)
                if h is not None:
                    for dl_id, active_h in list(self._active_handles.items()):
                        if active_h == h:
                            self._flushed_handles.add(dl_id)
                            break

    def _release_handle_and_maybe_close_session(self, download_id: str, handle: Any = None) -> None:
        """Remove the completed/paused torrent handle while persisting and keeping the DHT routing table warm."""
        self._active_handles.pop(download_id, None)
        self._resume_files.pop(download_id, None)
        self._flushed_handles.discard(download_id)
        self.save_session_state()
        if self._session is not None and handle is not None:
            try:
                self._session.remove_torrent(handle)
            except Exception:
                pass

    def update_speed_limit(self, max_bytes_per_sec: int) -> None:
        if self._session is not None:
            try:
                self._session.apply_settings({"download_rate_limit": max(0, int(max_bytes_per_sec))})
            except Exception as exc:
                logger.debug("Failed to apply torrent speed limit: %s", exc)

    def request_pause(self, download_id: str) -> None:
        self._pause_flags.add(download_id)

    def request_cancel(self, download_id: str) -> None:
        self._cancel_flags.add(download_id)

    async def probe_torrent(self, url: str) -> dict[str, Any]:
        """Inspect a magnet link or .torrent URL and return immediate metadata."""
        raw = url.strip()
        if is_magnet_url(raw):
            meta = parse_magnet_metadata(raw)
            filename = meta["display_name"]
            category = infer_torrent_category(filename)
            return {
                "is_media": False,
                "is_torrent": True,
                "url": raw,
                "filename": filename,
                "category": category,
                "total_size": 0,
                "supports_range": True,
                "mime_type": "application/x-bittorrent",
                "info_hash": meta["info_hash"],
                "tracker_count": len(meta["trackers"]),
            }

        # Otherwise it's an HTTP/HTTPS .torrent URL
        lt = _import_libtorrent()
        timeout = aiohttp.ClientTimeout(total=20)
        async with aiohttp.ClientSession(timeout=timeout) as client:
            async with client.get(raw) as resp:
                resp.raise_for_status()
                torrent_bytes = await resp.read()

        ti = lt.torrent_info(torrent_bytes)
        name = sanitize_filename(ti.name() or "torrent_download")
        category = infer_torrent_category(name)
        return {
            "is_media": False,
            "is_torrent": True,
            "url": raw,
            "filename": name,
            "category": category,
            "total_size": int(ti.total_size()),
            "supports_range": True,
            "mime_type": "application/x-bittorrent",
            "info_hash": str(ti.info_hashes().v1),
            "tracker_count": len(ti.trackers()),
        }

    def _build_piece_segments(
        self,
        download_id: str,
        total_size: int,
        pieces_bitfield: Any,
        num_pieces: int,
        overall_speed: float,
        num_Virtual_segments: int = 8,
    ) -> list[SegmentState]:
        """Partition torrent pieces into virtual segments so the UI segment bar shows swarm piece progress."""
        if total_size <= 0 or num_pieces <= 0:
            return []

        seg_count = min(num_Virtual_segments, num_pieces)
        chunk_bytes = max(1, total_size // seg_count)
        pieces_per_seg = max(1, num_pieces // seg_count)
        segments: list[SegmentState] = []

        active_seg_indices: list[int] = []
        raw_counts: list[tuple[int, int]] = []
        for idx in range(seg_count):
            p_start = idx * pieces_per_seg
            p_end = num_pieces if idx == seg_count - 1 else min(num_pieces, (idx + 1) * pieces_per_seg)
            span_len = max(1, p_end - p_start)
            step = max(1, span_len // 64)
            sample_indices = range(p_start, p_end, step)
            total_p = max(1, len(sample_indices))
            done_p = 0
            try:
                for p in sample_indices:
                    if pieces_bitfield[p]:
                        done_p += 1
            except Exception:
                pass
            raw_counts.append((done_p, total_p))
            if done_p < total_p:
                active_seg_indices.append(idx)

        speed_per_active = (
            overall_speed / len(active_seg_indices) if active_seg_indices and overall_speed > 0 else 0.0
        )

        for idx in range(seg_count):
            start_b = idx * chunk_bytes
            end_b = (total_size - 1) if idx == seg_count - 1 else ((idx + 1) * chunk_bytes - 1)
            seg_total = max(1, end_b - start_b + 1)
            done_p, total_p = raw_counts[idx]
            ratio = min(1.0, done_p / float(total_p))
            seg_done = seg_total if done_p >= total_p else int(seg_total * ratio)
            if done_p >= total_p:
                seg_status = SegmentStatus.COMPLETED.value
                seg_speed = 0.0
            elif done_p > 0 or overall_speed > 0:
                seg_status = SegmentStatus.DOWNLOADING.value
                seg_speed = speed_per_active
            else:
                seg_status = SegmentStatus.PENDING.value
                seg_speed = 0.0

            segments.append(
                SegmentState(
                    download_id=download_id,
                    index=idx,
                    start_byte=start_b,
                    end_byte=end_b,
                    downloaded_bytes=seg_done,
                    status=seg_status,
                    temp_path=f"swarm_pieces_{idx}",
                    speed=seg_speed,
                )
            )
        return segments

    async def execute_download(self, item: DownloadItem) -> DownloadItem:
        """Download a magnet link or .torrent file using libtorrent with resume support."""
        self._pause_flags.discard(item.id)
        self._cancel_flags.discard(item.id)

        lt = _import_libtorrent()
        session = self._ensure_session()
        settings = self.get_settings()

        dest_path = Path(item.destination)
        save_dir = dest_path.parent
        save_dir.mkdir(parents=True, exist_ok=True)

        parts_dir = Path(settings.temp_dir) / item.id
        parts_dir.mkdir(parents=True, exist_ok=True)
        resume_file = parts_dir / "resume.fastresume"
        torrent_cache_file = parts_dir / "metadata.torrent"

        handle: Any = None
        try:
            # Load from fastresume if available
            params: Any = None
            if resume_file.exists():
                try:
                    resume_bytes = resume_file.read_bytes()
                    params = lt.read_resume_data(resume_bytes)
                except Exception as exc:
                    logger.warning("Could not read fastresume for %s: %s", item.id, exc)
                    params = None

            if params is None:
                if is_magnet_url(item.url):
                    params = lt.parse_magnet_uri(item.url)
                else:
                    # Download .torrent file over HTTP(S)
                    if not torrent_cache_file.exists():
                        timeout = aiohttp.ClientTimeout(total=30)
                        async with aiohttp.ClientSession(timeout=timeout) as client:
                            async with client.get(item.url, headers=item.headers or None) as resp:
                                resp.raise_for_status()
                                torrent_cache_file.write_bytes(await resp.read())
                    params = lt.add_torrent_params()
                    params.ti = lt.torrent_info(str(torrent_cache_file))

            if torrent_cache_file.exists() and getattr(params, "ti", None) is None:
                try:
                    params.ti = lt.torrent_info(str(torrent_cache_file))
                except Exception:
                    pass

            params.save_path = str(save_dir)
            params.max_connections = 200
            params.max_uploads = 24
            existing_trackers = list(getattr(params, "trackers", []) or [])
            merged_trackers = await self._get_optimized_trackers(existing_trackers)
            params.trackers = merged_trackers
            # Place all trackers in tier 0 so libtorrent queries all of them simultaneously
            try:
                params.tracker_tiers = [0] * len(merged_trackers)
            except Exception:
                pass

            handle = session.add_torrent(params)
            self._active_handles[item.id] = handle
            self._resume_files[item.id] = resume_file
            self._flushed_handles.discard(item.id)
            handle.set_max_connections(200)
            handle.set_max_uploads(24)
            handle.resume()
            try:
                handle.force_reannounce()
                handle.force_dht_announce()
            except Exception:
                pass

            item.mime_type = "application/x-bittorrent"
            item.supports_range = True
            item.status = DownloadStatus.PROBING.value
            self.db.upsert_download(item)
            if self.on_progress:
                await self.on_progress(item)

            metadata_initialized = False
            last_db_save = 0.0
            last_ui_emit = 0.0
            last_resume_checkpoint = time.monotonic()
            prev_done_bytes = 0
            speed_monitor = SpeedMonitor(window_seconds=5.0)

            while True:
                self._drain_session_alerts()

                if item.id in self._cancel_flags:
                    self._release_handle_and_maybe_close_session(item.id, handle)
                    item.status = DownloadStatus.CANCELLED.value
                    item.speed = 0.0
                    item.eta = None
                    self.db.upsert_download(item)
                    return item

                if item.id in self._pause_flags:
                    handle.pause()
                    try:
                        if handle.status().has_metadata:
                            resume_buf = lt.write_resume_data_buf(handle.status())
                            resume_file.write_bytes(bytes(resume_buf))
                    except Exception as exc:
                        logger.debug("Could not write fastresume on pause for %s: %s", item.id, exc)
                    self._release_handle_and_maybe_close_session(item.id, handle)
                    item.status = DownloadStatus.PAUSED.value
                    item.speed = 0.0
                    item.eta = None
                    for seg in item.segments:
                        if seg.status == SegmentStatus.DOWNLOADING.value:
                            seg.status = SegmentStatus.PAUSED.value
                            seg.speed = 0.0
                    self.db.upsert_download(item)
                    if self.on_progress:
                        await self.on_progress(item)
                    return item

                st = handle.status()

                if st.errc and st.errc.value() != 0:
                    raise RuntimeError(f"BitTorrent error: {st.errc.message()}")

                if not st.has_metadata:
                    item.status = DownloadStatus.PROBING.value
                    item.connections = max(0, int(st.num_peers))
                    item.speed = float(st.download_rate)
                    now = time.monotonic()
                    if self.on_progress and (now - last_ui_emit >= 0.25):
                        last_ui_emit = now
                        await self.on_progress(item)
                    await asyncio.sleep(0.1)
                    continue

                if not metadata_initialized:
                    metadata_initialized = True
                    ti = handle.torrent_file()
                    if ti is not None:
                        item.total_size = int(ti.total_size())
                        real_name = sanitize_filename(ti.name() or item.filename)
                        if real_name:
                            item.filename = real_name
                            item.destination = str(save_dir / ti.name())
                        # Apply qBittorrent-style first/last piece priority for instant media headers & preview
                        self._apply_first_last_piece_priority(handle, ti)
                        try:
                            bencoded = lt.bencode(lt.write_torrent_file(lt.write_resume_data(st)))
                            torrent_cache_file.write_bytes(bytes(bencoded))
                        except Exception:
                            pass
                    # Immediately trigger fresh tracker & DHT announce now that metadata is ready
                    try:
                        handle.force_reannounce()
                        handle.force_dht_announce()
                    except Exception:
                        pass

                now = time.monotonic()
                done_now = int(st.total_wanted_done)
                delta_bytes = max(0, done_now - prev_done_bytes)
                prev_done_bytes = done_now
                if delta_bytes > 0:
                    speed_monitor.add_sample(delta_bytes, now)

                item.status = DownloadStatus.DOWNLOADING.value
                item.downloaded_size = done_now
                if st.total_wanted > 0:
                    item.total_size = int(st.total_wanted)
                lt_rate = float(st.download_rate)
                mon_rate = speed_monitor.average(now)
                item.speed = lt_rate if lt_rate > 0 else mon_rate
                item.connections = max(0, int(st.num_peers))

                remaining = max(0, item.total_size - item.downloaded_size)
                item.eta = int(remaining / item.speed) if item.speed > 1 else None

                should_emit_ui = (now - last_ui_emit) >= 0.25 or st.is_seeding or st.is_finished
                if should_emit_ui:
                    ti = handle.torrent_file()
                    num_pieces = ti.num_pieces() if ti is not None else 0
                    if num_pieces > 0 and item.total_size > 0:
                        item.segments = self._build_piece_segments(
                            download_id=item.id,
                            total_size=item.total_size,
                            pieces_bitfield=st.pieces,
                            num_pieces=num_pieces,
                            overall_speed=item.speed,
                        )

                # Periodic atomic fastresume checkpointing every 15s (like qBittorrent's saveResumeDataInterval)
                if (now - last_resume_checkpoint) >= 15.0:
                    last_resume_checkpoint = now
                    try:
                        handle.save_resume_data()
                    except Exception:
                        pass

                if (now - last_db_save) >= 1.5:
                    last_db_save = now
                    await asyncio.to_thread(self.db.upsert_download, item)

                if self.on_progress and should_emit_ui:
                    last_ui_emit = now
                    await self.on_progress(item)

                if st.is_seeding or st.is_finished:
                    self._flushed_handles.discard(item.id)
                    handle.flush_cache()
                    for _ in range(50):
                        self._drain_session_alerts()
                        if item.id in self._flushed_handles:
                            break
                        await asyncio.sleep(0.02)
                    self._release_handle_and_maybe_close_session(item.id, handle)

                    item.downloaded_size = item.total_size
                    item.status = DownloadStatus.COMPLETED.value
                    item.speed = 0.0
                    item.eta = 0
                    item.completed_at = utc_now_iso()
                    item.error_message = None
                    for seg in item.segments:
                        seg.downloaded_bytes = seg.total_bytes
                        seg.status = SegmentStatus.COMPLETED.value
                        seg.speed = 0.0
                    self.db.upsert_download(item)
                    if self.on_progress:
                        await self.on_progress(item)
                    return item

                await asyncio.sleep(0.1)

        except Exception as exc:
            logger.error("Torrent download %s failed: %s", item.id, exc)
            self._release_handle_and_maybe_close_session(item.id, handle)
            item.status = DownloadStatus.FAILED.value
            item.speed = 0.0
            item.eta = None
            item.error_message = str(exc)
            self.db.upsert_download(item)
            return item

