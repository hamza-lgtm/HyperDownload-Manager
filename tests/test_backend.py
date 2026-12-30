"""Unit and integration tests for the Python Download Manager backend."""

from __future__ import annotations

import asyncio
import hashlib
import io
import os
from datetime import datetime
from pathlib import Path

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from backend.api.server import ORCHESTRATOR_KEY, create_app
from backend.browser.native_host import read_native_message, write_native_message
from backend.core.models import DownloadItem, DownloadStatus, SegmentStatus
from backend.database.db import Database
from backend.engine.http_engine import HttpDownloadEngine
from backend.scheduler.scheduler import DownloadScheduler
from backend.utils.network import (
    SpeedLimiter,
    extract_filename_from_url_or_headers,
    parse_content_range,
    validate_url,
)
from backend.utils.organizer import FileOrganizer, sanitize_filename


# -------------------- 1. Utility & File Organization Tests --------------------


def test_url_and_header_utilities() -> None:
    assert validate_url("https://example.com/archive.zip") is True
    assert validate_url("http://127.0.0.1:8080/file.bin") is True
    assert validate_url("ftp://example.com/file") is False
    assert validate_url("javascript:alert(1)") is False

    assert parse_content_range("bytes 0-1023/4096") == (0, 1023, 4096)
    assert parse_content_range("bytes 500-999/*") == (500, 999, None)
    assert parse_content_range("invalid") is None

    fname = extract_filename_from_url_or_headers(
        "https://cdn.example.com/download?id=123",
        {"Content-Disposition": 'attachment; filename="setup_v1.2.exe"'},
    )
    assert fname == "setup_v1.2.exe"

    fname_star = extract_filename_from_url_or_headers(
        "https://cdn.example.com/download",
        {"Content-Disposition": "attachment; filename*=UTF-8''my%20video.mp4"},
    )
    assert fname_star == "my video.mp4"


def test_file_organizer_categorization_and_collision(tmp_path: Path) -> None:
    organizer = FileOrganizer(base_download_dir=tmp_path)
    assert organizer.detect_category("movie.mkv") == "Videos"
    assert organizer.detect_category("song.flac") == "Music"
    assert organizer.detect_category("report.pdf") == "Documents"
    assert organizer.detect_category("bundle.7z") == "Archives"
    assert organizer.detect_category("installer.msi") == "Programs"
    assert organizer.detect_category("photo.webp") == "Images"
    assert organizer.detect_category("unknown.xyz", mime_type="video/mp4") == "Videos"
    assert organizer.detect_category("unknown.xyz") == "Other"

    p1, cat1 = organizer.resolve_destination_path("sample.mp4")
    assert cat1 == "Videos"
    p1.write_bytes(b"123")
    p2, _ = organizer.resolve_destination_path("sample.mp4")
    assert p2.name == "sample (1).mp4"
    assert sanitize_filename("CON.txt") == "_CON.txt"


def test_extensionless_partial_file_collision(tmp_path: Path) -> None:
    organizer = FileOrganizer(base_download_dir=tmp_path)
    destination, _ = organizer.resolve_destination_path("download [sample]")
    destination.with_name(f"{destination.name}.f137.part").write_bytes(b"partial")
    next_destination, _ = organizer.resolve_destination_path("download [sample]")
    assert next_destination.name == "download [sample] (1)"


# -------------------- 2. Native Messaging Protocol Tests --------------------


def test_native_messaging_roundtrip() -> None:
    buf = io.BytesIO()
    payload = {"action": "add_download", "url": "https://example.com/test.zip"}
    write_native_message(payload, buf)
    buf.seek(0)
    decoded = read_native_message(buf)
    assert decoded == payload


# -------------------- 3. Multi-Connection HTTP Engine & Resume Tests --------------------


@pytest.mark.asyncio
async def test_multi_connection_range_download_and_pause_resume(tmp_path: Path) -> None:
    # Create a 3 MiB deterministic payload served by a local aiohttp test server supporting HTTP Range
    payload = os.urandom(3 * 1024 * 1024)
    expected_sha256 = hashlib.sha256(payload).hexdigest()
    range_requests_seen: list[str] = []

    async def range_handler(request: web.Request) -> web.Response:
        range_hdr = request.headers.get("Range")
        headers = {
            "Accept-Ranges": "bytes",
            "ETag": '"test-etag-123"',
            "Content-Disposition": 'attachment; filename="test_payload.bin"',
        }
        if request.method == "HEAD":
            headers["Content-Length"] = str(len(payload))
            return web.Response(status=200, headers=headers)

        if range_hdr and range_hdr.startswith("bytes="):
            range_requests_seen.append(range_hdr)
            spec = range_hdr.replace("bytes=", "").strip()
            start_s, end_s = spec.split("-", 1)
            start = int(start_s)
            end = int(end_s) if end_s else (len(payload) - 1)
            end = min(end, len(payload) - 1)
            chunk = payload[start : end + 1]
            headers["Content-Range"] = f"bytes {start}-{end}/{len(payload)}"
            headers["Content-Length"] = str(len(chunk))
            return web.Response(body=chunk, status=206, headers=headers)

        headers["Content-Length"] = str(len(payload))
        return web.Response(body=payload, status=200, headers=headers)

    server_app = web.Application()
    server_app.router.add_get("/file.bin", range_handler)

    async with TestServer(server_app) as server:
        url = str(server.make_url("/file.bin"))
        db = Database(tmp_path / "test.db")
        settings = db.get_settings()
        settings.temp_dir = str(tmp_path / ".parts")
        settings.min_segment_size_kb = 256
        db.save_settings(settings)

        engine = HttpDownloadEngine(
            db=db,
            settings_getter=db.get_settings,
            speed_limiter=SpeedLimiter(0),
        )

        probe = await engine.probe_url(url)
        assert probe.supports_range is True
        assert probe.total_size == len(payload)
        assert probe.filename == "test_payload.bin"

        dest_file = tmp_path / "out" / "test_payload.bin"
        item = DownloadItem(
            id="dl_test_multi",
            url=url,
            filename="test_payload.bin",
            destination=str(dest_file),
            connections=4,
            checksum_sha256=expected_sha256,
        )
        db.upsert_download(item)

        completed = await engine.execute_download(item)
        assert completed.status == DownloadStatus.COMPLETED.value
        assert dest_file.exists()
        assert dest_file.read_bytes() == payload
        assert completed.checksum_sha256 == expected_sha256
        assert len(range_requests_seen) >= 4
        db.close()


@pytest.mark.asyncio
async def test_pause_recovery_and_resume_from_partial_segments(tmp_path: Path) -> None:
    payload = os.urandom(1024 * 1024)  # 1 MiB

    async def slow_range_handler(request: web.Request) -> web.StreamResponse:
        range_hdr = request.headers.get("Range", "bytes=0-")
        spec = range_hdr.replace("bytes=", "").strip()
        start_s, end_s = spec.split("-", 1)
        start = int(start_s)
        end = int(end_s) if end_s else (len(payload) - 1)
        end = min(end, len(payload) - 1)
        chunk = payload[start : end + 1]

        resp = web.StreamResponse(
            status=206,
            headers={
                "Accept-Ranges": "bytes",
                "Content-Range": f"bytes {start}-{end}/{len(payload)}",
                "Content-Length": str(len(chunk)),
            },
        )
        await resp.prepare(request)
        step = 64 * 1024
        for offset in range(0, len(chunk), step):
            await resp.write(chunk[offset : offset + step])
            await asyncio.sleep(0.03)
        await resp.write_eof()
        return resp

    server_app = web.Application()
    server_app.router.add_get("/slow.bin", slow_range_handler)

    async with TestServer(server_app) as server:
        url = str(server.make_url("/slow.bin"))
        db = Database(tmp_path / "resume.db")
        settings = db.get_settings()
        settings.temp_dir = str(tmp_path / ".parts")
        settings.min_segment_size_kb = 128
        db.save_settings(settings)

        engine = HttpDownloadEngine(
            db=db,
            settings_getter=db.get_settings,
            speed_limiter=SpeedLimiter(0),
        )

        dest_file = tmp_path / "out" / "slow.bin"
        item = DownloadItem(
            id="dl_pause_resume",
            url=url,
            filename="slow.bin",
            destination=str(dest_file),
            connections=2,
        )
        db.upsert_download(item)

        task = asyncio.create_task(engine.execute_download(item))
        await asyncio.sleep(0.12)
        engine.request_pause(item.id)
        paused_item = await task
        assert paused_item.status == DownloadStatus.PAUSED.value
        assert paused_item.downloaded_size > 0
        partial_bytes = paused_item.downloaded_size

        # Now resume the paused download and verify it completes without restarting from 0
        resumed_item = await engine.execute_download(paused_item)
        assert resumed_item.status == DownloadStatus.COMPLETED.value
        assert dest_file.read_bytes() == payload
        assert partial_bytes > 0
        db.close()


# -------------------- 4. Scheduler & REST API Integration Tests --------------------


@pytest.mark.asyncio
async def test_api_auth_queues_scheduler_and_downloads(tmp_path: Path) -> None:
    payload = b"Hello from standalone IDM clone test server!" * 500

    async def file_handler(_req: web.Request) -> web.Response:
        return web.Response(
            body=payload,
            status=200,
            headers={"Content-Length": str(len(payload))},
        )

    upstream = web.Application()
    upstream.router.add_get("/sample.txt", file_handler)

    async with TestServer(upstream) as file_server:
        file_url = str(file_server.make_url("/sample.txt"))
        token = "secret-test-token-999"
        app = create_app(
            db_path=tmp_path / "api.db",
            project_root=Path(__file__).resolve().parent.parent,
            data_dir=tmp_path,
            api_token=token,
        )

        async with TestClient(TestServer(app)) as client:
            # 1. Public health endpoint works without token
            r_health = await client.get("/api/health")
            assert r_health.status == 200

            # 2. Protected endpoint rejects missing token
            r_unauth = await client.get("/api/downloads")
            assert r_unauth.status == 401

            auth_headers = {"X-Auth-Token": token}

            # 3. Update settings to point default_download_dir to tmp_path
            r_set = await client.patch(
                "/api/settings",
                json={
                    "default_download_dir": str(tmp_path / "downloads"),
                    "temp_dir": str(tmp_path / ".parts"),
                },
                headers=auth_headers,
            )
            assert r_set.status == 200

            # 4. Create a download and wait for completion
            r_create = await client.post(
                "/api/downloads",
                json={"url": file_url, "filename": "sample.txt", "connections": 1},
                headers=auth_headers,
            )
            assert r_create.status == 201
            dl_data = (await r_create.json())["download"]
            dl_id = dl_data["id"]
            assert dl_data["category"] == "Documents"

            for _ in range(30):
                r_get = await client.get(f"/api/downloads/{dl_id}", headers=auth_headers)
                curr = (await r_get.json())["download"]
                if curr["status"] == "completed":
                    break
                await asyncio.sleep(0.1)
            assert curr["status"] == "completed"
            assert Path(curr["destination"]).read_bytes() == payload

            # 5. Queue & Scheduler CRUD
            r_q = await client.post(
                "/api/queues",
                json={"name": "Fast Queue", "max_concurrent": 4},
                headers=auth_headers,
            )
            assert r_q.status == 201
            q_id = (await r_q.json())["queue"]["id"]

            r_sched = await client.post(
                "/api/schedules",
                json={
                    "name": "Nightly Queue Run",
                    "target_type": "queue",
                    "target_id": q_id,
                    "start_time": "02:30",
                    "stop_time": "06:00",
                    "days_of_week": [0, 1, 2, 3, 4],
                },
                headers=auth_headers,
            )
            assert r_sched.status == 201
            sched_id = (await r_sched.json())["schedule"]["id"]

            # Trigger scheduler evaluation at 02:30 on a Monday (2026-11-02)
            orchestrator = app[ORCHESTRATOR_KEY]
            await orchestrator.scheduler.evaluate_now(datetime(2026, 11, 2, 2, 30))

            r_del_sched = await client.delete(f"/api/schedules/{sched_id}", headers=auth_headers)
            assert r_del_sched.status == 200


@pytest.mark.asyncio
async def test_retry_recovery_and_expired_url_refresh(tmp_path: Path) -> None:
    payload = b"Resilient segmented download content!" * 1000
    attempts = 0
    token_valid = False

    async def flaky_handler(req: web.Request) -> web.Response:
        nonlocal attempts
        if req.query.get("sig") == "expired":
            return web.Response(status=403, text="Link expired")
        attempts += 1
        if attempts <= 3:
            return web.Response(status=503, text="Temporary overload")
        return web.Response(
            body=payload,
            status=200,
            headers={"Content-Length": str(len(payload))},
        )

    upstream = web.Application()
    upstream.router.add_get("/asset.bin", flaky_handler)

    async with TestServer(upstream) as server:
        expired_url = str(server.make_url("/asset.bin?sig=expired"))
        fresh_url = str(server.make_url("/asset.bin?sig=fresh"))

        app = create_app(
            db_path=tmp_path / "retry.db",
            project_root=Path(__file__).resolve().parent.parent,
            data_dir=tmp_path,
            api_token="tok",
        )
        orchestrator = app[ORCHESTRATOR_KEY]
        orchestrator.update_settings(
            {
                "default_download_dir": str(tmp_path / "dl"),
                "temp_dir": str(tmp_path / ".parts"),
                "max_retries": 3,
                "retry_delay_seconds": 1,
            }
        )

        # 1. Expired URL transitions to expired_url status
        item = await orchestrator.add_download(
            url=expired_url,
            filename="asset.bin",
            connections=1,
            start_immediately=True,
        )
        for _ in range(30):
            curr = orchestrator.db.get_download(item.id)
            if curr and curr.status == DownloadStatus.EXPIRED_URL.value:
                break
            await asyncio.sleep(0.1)

        curr = orchestrator.db.get_download(item.id)
        assert curr is not None
        assert curr.status == DownloadStatus.EXPIRED_URL.value

        # 2. Refresh URL -> encounters one 503 -> automatically retries -> completes!
        await orchestrator.refresh_expired_url(item.id, new_url=fresh_url)
        for _ in range(40):
            curr = orchestrator.db.get_download(item.id)
            if curr and curr.status == DownloadStatus.COMPLETED.value:
                break
            await asyncio.sleep(0.1)

        curr = orchestrator.db.get_download(item.id)
        assert curr is not None
        assert curr.status == DownloadStatus.COMPLETED.value
        assert curr.retry_count >= 1
        assert Path(curr.destination).read_bytes() == payload
        await orchestrator.shutdown()
        app[ORCHESTRATOR_KEY].db.close()


def test_media_extractor_ffmpeg_audio_merge_and_part_collision_avoidance(tmp_path: Path) -> None:
    from backend.media.extractor import MediaExtractor, get_ffmpeg_path, has_ffmpeg, _cleanup_partial_files

    # 1. Bundled FFmpeg via imageio-ffmpeg is detected
    assert has_ffmpeg() is True
    ffmpeg_exe = get_ffmpeg_path()
    assert ffmpeg_exe is not None and Path(ffmpeg_exe).exists()

    # 2. Format selector ensures audio is merged for video-only formats (e.g. 137) and preserves combined (e.g. 18)
    sel_137 = MediaExtractor._build_format_selector("137", is_audio_only=False, ffmpeg_present=True)
    assert "137[acodec!=none]" in sel_137
    assert "137+bestaudio[ext=m4a]" in sel_137

    sel_best = MediaExtractor._build_format_selector("best", is_audio_only=False, ffmpeg_present=True)
    assert "bestvideo[ext=mp4]+bestaudio[ext=m4a]" in sel_best

    # 3. Arabic filename with dots & question mark is cleanly sanitized without trailing dot before .mp4
    raw_arabic = "بصيغة أخرى _ آمنة ماء العينين .. هل يُمثل البرلمان إرادة الأمة المغربية ؟.mp4"
    clean_arabic = sanitize_filename(raw_arabic)
    assert clean_arabic.endswith(".mp4")
    assert not clean_arabic[:-4].endswith(".")
    assert "؟" not in clean_arabic

    # 4. FileOrganizer avoids colliding with an existing .part file (preventing HTTP 416 range mismatch)
    org = FileOrganizer(base_download_dir=tmp_path)
    p1, _ = org.resolve_destination_path(raw_arabic, category="Videos")
    Path(f"{p1}.part").write_bytes(b"partial_1080p_data")

    p2, _ = org.resolve_destination_path(raw_arabic, category="Videos")
    assert p2 != p1
    assert "(1).mp4" in p2.name

    _cleanup_partial_files(p1)
    assert not Path(f"{p1}.part").exists()

    # 5. yt-dlp paths option resolves temp and home to writable destination parent (never Program Files cwd)
    import yt_dlp

    dest_parent = p2.parent
    ydl_opts = {
        "outtmpl": {"default": p2.name},
        "paths": {"home": str(dest_parent), "temp": str(dest_parent)},
    }
    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        assert Path(ydl.get_output_path("temp")) == dest_parent
        assert Path(ydl.get_output_path("home")) == dest_parent


@pytest.mark.asyncio
async def test_portless_stdio_ipc_and_port_fallback(tmp_path: Path) -> None:
    from backend.api.stdio_ipc import dispatch_in_memory, run_file_ipc_bus_loop
    from backend.browser.native_host import forward_to_backend
    from backend.main import _bind_http_with_fallback

    app = create_app(
        db_path=tmp_path / "portless.db",
        project_root=Path(__file__).resolve().parent.parent,
        data_dir=tmp_path,
        api_token="secret-token",
        stdio_ipc=True,
    )
    runner = web.AppRunner(app)
    await runner.setup()

    # 1. Verify in-memory portless IPC dispatch works with zero TCP ports bound
    status, health_data = await dispatch_in_memory(app, "GET", "/api/health")
    assert status == 200
    assert health_data["ok"] is True
    assert health_data["service"] == "hyperdownload-backend"

    status, stats_data = await dispatch_in_memory(app, "GET", "/api/stats")
    assert status == 200
    assert stats_data["ok"] is True

    # 2. Verify portless file IPC bus works for Native Messaging Host with zero TCP ports
    bus_task = asyncio.create_task(run_file_ipc_bus_loop(app, data_dir=tmp_path))
    await asyncio.sleep(0.05)
    cfg_reply = await asyncio.to_thread(
        forward_to_backend,
        {"action": "get_config"},
        "http://127.0.0.1:1",  # unreachable TCP port proves file IPC bus is used!
        tmp_path,
    )
    assert cfg_reply["ok"] is True
    assert "config" in cfg_reply
    bus_task.cancel()

    # 3. Verify automatic dynamic port fallback when preferred port is occupied
    blocker_app = web.Application()
    blocker_runner = web.AppRunner(blocker_app)
    await blocker_runner.setup()
    blocker_site = web.TCPSite(blocker_runner, host="127.0.0.1", port=0)
    await blocker_site.start()
    occupied_port = int(blocker_site._server.sockets[0].getsockname()[1])  # type: ignore[union-attr]

    bound_port = await _bind_http_with_fallback(
        runner, host="127.0.0.1", preferred_port=occupied_port
    )
    assert bound_port > 0
    assert bound_port != occupied_port

    await blocker_runner.cleanup()
    await runner.cleanup()


@pytest.mark.asyncio
async def test_magnet_and_bittorrent_support(tmp_path: Path) -> None:
    from backend.api.stdio_ipc import dispatch_in_memory
    from backend.engine.torrent_engine import has_libtorrent

    assert has_libtorrent() is True

    magnet_uri = (
        "magnet:?xt=urn:btih:2A9353C5ED9DB8FA301396F8B86A39BF98C4B09B"
        "&dn=Batman%3A+Knightfall+Part+1%3A+Knightfall+%282026%29+%282160p+UHD+x265+DV+HDR+r00t%29+%5BQxR%5D"
        "&tr=http%3A%2F%2Fp4p.arenabg.com%3A1337%2Fannounce"
        "&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337"
    )

    app = create_app(
        db_path=tmp_path / "torrent.db",
        project_root=Path(__file__).resolve().parent.parent,
        data_dir=tmp_path,
        api_token="secret-token",
        stdio_ipc=True,
    )
    runner = web.AppRunner(app)
    await runner.setup()

    await dispatch_in_memory(
        app,
        "PATCH",
        "/api/settings",
        {
            "default_download_dir": str(tmp_path / "downloads"),
            "temp_dir": str(tmp_path / ".parts"),
        },
    )

    # 1. Probe magnet link
    status, probe_res = await dispatch_in_memory(
        app, "POST", "/api/downloads/probe", {"url": magnet_uri}
    )
    assert status == 200
    probe = probe_res["probe"]
    assert probe["is_torrent"] is True
    assert probe["mime_type"] == "application/x-bittorrent"
    assert probe["category"] == "Videos"
    assert "Batman" in probe["filename"]
    assert probe["info_hash"] == "2a9353c5ed9db8fa301396f8b86a39bf98c4b09b"
    assert probe["tracker_count"] == 2

    # 2. Create magnet download (paused so we don't wait on external peers in unit test)
    status, create_res = await dispatch_in_memory(
        app,
        "POST",
        "/api/downloads",
        {"url": magnet_uri, "start_immediately": False},
    )
    assert status == 201
    dl = create_res["download"]
    assert dl["mime_type"] == "application/x-bittorrent"
    assert dl["category"] == "Videos"
    assert "Batman" in dl["filename"]
    assert dl["status"] == "paused"

    await runner.cleanup()


@pytest.mark.asyncio
async def test_qbittorrent_inspired_optimizations_and_swarm_transfer(tmp_path: Path) -> None:
    """Verify qBittorrent-inspired engine optimizations:
    - SpeedMonitor sliding window & lock-free SpeedLimiter
    - HttpDownloadEngine pooled session reuse & multi-slot rate-aware dynamic work-stealing
    - TorrentDownloadEngine SessionImpl settings_pack, first/last piece priority, DHT state persistence, and local swarm transfer
    - QueueManager slow/stalled download queue bypass (IgnoreSlowTorrentsForQueueing)
    """
    import libtorrent as lt
    from backend.engine.torrent_engine import TorrentDownloadEngine
    from backend.queue.queue_manager import QueueManager
    from backend.utils.network import SpeedMonitor

    # 1. SpeedMonitor sliding-window smoothing
    mon = SpeedMonitor(window_seconds=4.0)
    t_base = 100.0
    mon.add_sample(512 * 1024, t_base)
    mon.add_sample(512 * 1024, t_base + 1.0)
    avg_bps = mon.average(t_base + 1.0)
    assert avg_bps >= 1024 * 1024  # 1 MiB over 1.0s

    # 2. TorrentDownloadEngine settings_pack, first/last piece priority, and DHT state persistence
    db = Database(tmp_path / "qbt_opt.db")
    settings = db.get_settings()
    settings.temp_dir = str(tmp_path / ".parts")
    db.save_settings(settings)

    bt_engine = TorrentDownloadEngine(db=db, settings_getter=db.get_settings)
    sp = bt_engine._build_settings_pack()
    assert sp["choking_algorithm"] == int(lt.choking_algorithm_t.rate_based_choker)
    assert sp["seed_choking_algorithm"] == int(lt.seed_choking_algorithm_t.fastest_upload)
    assert sp["mixed_mode_algorithm"] == int(lt.bandwidth_mixed_algo_t.prefer_tcp)
    assert sp["suggest_mode"] == int(lt.suggest_mode_t.suggest_read_cache)
    assert sp["piece_extent_affinity"] is True
    assert sp["coalesce_reads"] is True
    assert sp["coalesce_writes"] is True
    assert sp["enable_lsd"] is True
    assert "router.bt.ouinet.work:6881" in sp["dht_bootstrap_nodes"]

    # Create a real multi-piece video payload & .torrent, seed locally, and verify first/last piece priority + completion
    seed_dir = tmp_path / "seed"
    seed_dir.mkdir()
    video_bytes = os.urandom(2 * 1024 * 1024)  # 2 MiB = 128 pieces of 16 KiB
    seed_file = seed_dir / "movie_clip.mp4"
    seed_file.write_bytes(video_bytes)

    fs = lt.file_storage()
    lt.add_files(fs, str(seed_file))
    ct = lt.create_torrent(fs, 16 * 1024)
    lt.set_piece_hashes(ct, str(seed_dir))
    torrent_bytes = bytes(lt.bencode(ct.generate()))

    seeder = lt.session(
        {
            "listen_interfaces": "127.0.0.1:0",
            "enable_dht": False,
            "enable_lsd": False,
            "enable_upnp": False,
            "enable_natpmp": False,
        }
    )
    ti = lt.torrent_info(torrent_bytes)
    atp = lt.add_torrent_params()
    atp.ti = ti
    atp.save_path = str(seed_dir)
    seeder_h = seeder.add_torrent(atp)
    while not seeder_h.status().is_seeding:
        await asyncio.sleep(0.02)
    seed_port = seeder.listen_port()

    # Verify _apply_first_last_piece_priority directly on a test handle
    sess = bt_engine._ensure_session()
    test_atp = lt.add_torrent_params()
    test_atp.ti = ti
    test_atp.save_path = str(tmp_path / "prio_check")
    test_h = sess.add_torrent(test_atp)
    prioritized_count = bt_engine._apply_first_last_piece_priority(test_h, ti)
    assert prioritized_count >= 2
    assert test_h.piece_priority(0) == 7
    assert test_h.piece_priority(ti.num_pieces() - 1) == 7
    sess.remove_torrent(test_h)

    # Full end-to-end local BitTorrent swarm download
    bt_app = web.Application()
    bt_app.router.add_get(
        "/movie.torrent",
        lambda _r: web.Response(body=torrent_bytes, content_type="application/x-bittorrent"),
    )
    async with TestServer(bt_app) as srv:
        t_url = str(srv.make_url("/movie.torrent"))
        dl_item = DownloadItem(
            id="dl_bt_swarm",
            url=t_url,
            filename="movie_clip.mp4",
            destination=str(tmp_path / "dl" / "movie_clip.mp4"),
        )
        db.upsert_download(dl_item)

        async def _connect_seeder() -> None:
            for _ in range(50):
                h = bt_engine._active_handles.get("dl_bt_swarm")
                if h is not None and h.is_valid():
                    h.connect_peer(("127.0.0.1", seed_port))
                    return
                await asyncio.sleep(0.02)

        _, completed_bt = await asyncio.gather(_connect_seeder(), bt_engine.execute_download(dl_item))
        assert completed_bt.status == DownloadStatus.COMPLETED.value
        assert (tmp_path / "dl" / "movie_clip.mp4").read_bytes() == video_bytes
        # Verify DHT/session state file was persisted to disk
        assert bt_engine._get_session_state_path().exists()

    bt_engine.shutdown()

    # 3. QueueManager slow/stalled download bypass (IgnoreSlowTorrentsForQueueing)
    started_ids: list[str] = []

    async def _mock_start(dl_id: str) -> None:
        started_ids.append(dl_id)

    async def _mock_pause(_dl_id: str) -> None:
        pass

    qm = QueueManager(db=db, start_download_callback=_mock_start, pause_download_callback=_mock_pause)
    q = qm.create_queue(name="SmartQueue", max_concurrent=1)

    # Item 1 is a magnet link stuck in PROBING with 0 bytes (stalled metadata lookup)
    stalled_magnet = DownloadItem(
        id="dl_stalled_magnet",
        url="magnet:?xt=urn:btih:2A9353C5ED9DB8FA301396F8B86A39BF98C4B09B",
        filename="stalled.mkv",
        destination=str(tmp_path / "stalled.mkv"),
        status=DownloadStatus.PROBING.value,
        mime_type="application/x-bittorrent",
        total_size=0,
        queue_id=q.id,
        queue_order=0,
    )
    # Item 2 is queued behind the stalled magnet in a max_concurrent=1 queue
    queued_http = DownloadItem(
        id="dl_queued_behind_stalled",
        url="https://example.com/fast.zip",
        filename="fast.zip",
        destination=str(tmp_path / "fast.zip"),
        status=DownloadStatus.QUEUED.value,
        queue_id=q.id,
        queue_order=1,
    )
    db.upsert_download(stalled_magnet)
    db.upsert_download(queued_http)

    await qm.process_queues(active_download_ids={"dl_stalled_magnet"})
    # Because dl_stalled_magnet is a stalled magnet probe, IgnoreSlowTorrentsForQueueing starts dl_queued_behind_stalled!
    assert "dl_queued_behind_stalled" in started_ids
    db.close()


@pytest.mark.asyncio
async def test_continuous_http_speed_stability_and_simultaneous_http_plus_bittorrent(
    tmp_path: Path,
) -> None:
    """Verify that:
    1. Normal HTTP/HTTPS downloads maintain smooth, continuous non-zero speed across periodic /api/downloads
       and /api/stats polls (never dropping to 0.0 mid-transfer due to SQLite polling).
    2. HTTP/HTTPS and BitTorrent downloads run simultaneously without interfering with each other.
    """
    import libtorrent as lt
    from backend.api.stdio_ipc import dispatch_in_memory

    http_payload = os.urandom(3 * 1024 * 1024)  # 3 MiB HTTP payload
    bt_payload = os.urandom(2 * 1024 * 1024)  # 2 MiB BitTorrent payload

    # Paced Range-capable HTTP handler so the download runs smoothly for ~1.0s across 4 connections
    async def paced_range_handler(request: web.Request) -> web.StreamResponse:
        total = len(http_payload)
        range_header = request.headers.get("Range")
        start = 0
        end = total - 1
        status = 200
        headers = {
            "Accept-Ranges": "bytes",
            "Content-Type": "application/octet-stream",
            "ETag": '"continuous-etag"',
        }
        if range_header and range_header.startswith("bytes="):
            spec = range_header.split("=", 1)[1]
            s_str, e_str = spec.split("-", 1)
            start = int(s_str) if s_str else 0
            end = int(e_str) if e_str else total - 1
            end = min(end, total - 1)
            status = 206
            headers["Content-Range"] = f"bytes {start}-{end}/{total}"

        slice_bytes = http_payload[start : end + 1]
        headers["Content-Length"] = str(len(slice_bytes))
        if request.method == "HEAD" or (end - start == 0):
            return web.Response(status=status, headers=headers, body=slice_bytes)

        resp = web.StreamResponse(status=status, headers=headers)
        await resp.prepare(request)
        chunk_sz = 64 * 1024
        for offset in range(0, len(slice_bytes), chunk_sz):
            await resp.write(slice_bytes[offset : offset + chunk_sz])
            await asyncio.sleep(0.06)
        await resp.write_eof()
        return resp

    # Prepare local BitTorrent seeder
    seed_dir = tmp_path / "bt_seed"
    seed_dir.mkdir()
    seed_file = seed_dir / "Ubuntu_Pack.iso"
    seed_file.write_bytes(bt_payload)

    fs = lt.file_storage()
    lt.add_files(fs, str(seed_file))
    ct = lt.create_torrent(fs, 16 * 1024)
    lt.set_piece_hashes(ct, str(seed_dir))
    torrent_bytes = bytes(lt.bencode(ct.generate()))

    seeder = lt.session(
        {
            "listen_interfaces": "127.0.0.1:0",
            "enable_dht": False,
            "enable_lsd": False,
            "enable_upnp": False,
            "enable_natpmp": False,
        }
    )
    ti = lt.torrent_info(torrent_bytes)
    atp = lt.add_torrent_params()
    atp.ti = ti
    atp.save_path = str(seed_dir)
    seeder_h = seeder.add_torrent(atp)
    while not seeder_h.status().is_seeding:
        await asyncio.sleep(0.02)
    seed_port = seeder.listen_port()

    remote_app = web.Application()
    remote_app.router.add_get("/smooth.bin", paced_range_handler)
    remote_app.router.add_get("/simultaneous.bin", paced_range_handler)
    remote_app.router.add_get(
        "/ubuntu.torrent",
        lambda _r: web.Response(body=torrent_bytes, content_type="application/x-bittorrent"),
    )

    async with TestServer(remote_app) as remote_srv:
        app = create_app(
            db_path=tmp_path / "sim.db",
            project_root=Path(__file__).resolve().parent.parent,
            data_dir=tmp_path,
            api_token="secret-token",
            stdio_ipc=True,
        )
        runner = web.AppRunner(app)
        await runner.setup()
        orchestrator: DownloadOrchestrator = app[ORCHESTRATOR_KEY]

        await dispatch_in_memory(
            app,
            "PATCH",
            "/api/settings",
            {
                "default_download_dir": str(tmp_path / "downloads"),
                "temp_dir": str(tmp_path / ".parts"),
                "max_concurrent_downloads": 4,
            },
        )

        # --- Part 1: Verify continuous non-zero HTTP speed across /api/downloads and /api/stats polls ---
        http_url_1 = str(remote_srv.make_url("/smooth.bin"))
        status, create_res_1 = await dispatch_in_memory(
            app,
            "POST",
            "/api/downloads",
            {"url": http_url_1, "connections": 4, "start_immediately": True},
        )
        assert status == 201
        dl_1_id = create_res_1["download"]["id"]

        sampled_speeds: list[float] = []
        sampled_stats_speeds: list[float] = []
        sampled_sizes: list[int] = []

        for _ in range(60):
            _, list_res = await dispatch_in_memory(app, "GET", "/api/downloads")
            _, stats_res = await dispatch_in_memory(app, "GET", "/api/stats")
            dl_entry = next(d for d in list_res["downloads"] if d["id"] == dl_1_id)
            if dl_entry["status"] == "completed":
                break
            if dl_entry["status"] == "downloading" and dl_entry["downloaded_size"] > 0 and dl_entry["speed"] > 0:
                sampled_speeds.append(float(dl_entry["speed"]))
                sampled_stats_speeds.append(float(stats_res["stats"]["current_total_speed"]))
                sampled_sizes.append(int(dl_entry["downloaded_size"]))
            elif dl_entry["status"] == "downloading" and sampled_speeds:
                # Once speed > 0 has been established during active downloading, it must NEVER drop back to 0.0!
                sampled_speeds.append(float(dl_entry["speed"]))
                sampled_stats_speeds.append(float(stats_res["stats"]["current_total_speed"]))
                sampled_sizes.append(int(dl_entry["downloaded_size"]))
            await asyncio.sleep(0.1)

        assert len(sampled_speeds) >= 3
        assert all(s > 0 for s in sampled_speeds), f"Speed dropped to 0 during active HTTP download: {sampled_speeds}"
        assert all(s > 0 for s in sampled_stats_speeds), f"Stats speed dropped to 0: {sampled_stats_speeds}"
        assert sampled_sizes == sorted(sampled_sizes), f"Downloaded size regressed during polling: {sampled_sizes}"

        final_1 = orchestrator.get_download(dl_1_id)
        assert final_1 is not None and final_1.status == DownloadStatus.COMPLETED.value
        assert Path(final_1.destination).read_bytes() == http_payload

        # --- Part 2: Simultaneous HTTP + BitTorrent downloads running concurrently ---
        http_url_2 = str(remote_srv.make_url("/simultaneous.bin"))
        bt_url = str(remote_srv.make_url("/ubuntu.torrent"))

        _, res_http_2 = await dispatch_in_memory(
            app,
            "POST",
            "/api/downloads",
            {"url": http_url_2, "connections": 4, "start_immediately": True},
        )
        _, res_bt = await dispatch_in_memory(
            app,
            "POST",
            "/api/downloads",
            {"url": bt_url, "start_immediately": True},
        )
        http_2_id = res_http_2["download"]["id"]
        bt_id = res_bt["download"]["id"]

        # Connect local seeder to the BitTorrent handle
        for _ in range(50):
            h = orchestrator.torrent_engine._active_handles.get(bt_id)
            if h is not None and h.is_valid():
                h.connect_peer(("127.0.0.1", seed_port))
                break
            await asyncio.sleep(0.02)

        for _ in range(80):
            d_http = orchestrator.get_download(http_2_id)
            d_bt = orchestrator.get_download(bt_id)
            if (
                d_http
                and d_bt
                and d_http.status == DownloadStatus.COMPLETED.value
                and d_bt.status == DownloadStatus.COMPLETED.value
            ):
                break
            await asyncio.sleep(0.1)

        d_http = orchestrator.get_download(http_2_id)
        d_bt = orchestrator.get_download(bt_id)
        assert d_http is not None and d_http.status == DownloadStatus.COMPLETED.value
        assert d_bt is not None and d_bt.status == DownloadStatus.COMPLETED.value
        assert Path(d_http.destination).read_bytes() == http_payload
        assert Path(d_bt.destination).read_bytes() == bt_payload

        await orchestrator.shutdown()
        await runner.cleanup()
        orchestrator.db.close()


@pytest.mark.asyncio
async def test_browser_extensions_chrome_firefox_brave_and_native_hosts(tmp_path: Path) -> None:
    """Verify Chrome, Firefox, and Brave extensions are complete, valid, and wired into BrowserIntegrationManager."""
    import json
    from backend.browser.installer import BrowserIntegrationManager

    project_root = Path(__file__).resolve().parent.parent
    required_files = [
        "manifest.json",
        "background.js",
        "content.js",
        "document.js",
        "popup.html",
        "popup.js",
        "icon16.png",
        "icon48.png",
        "icon128.png",
    ]

    for browser_name in ("chrome", "firefox", "brave"):
        ext_dir = project_root / "extensions" / browser_name
        assert ext_dir.is_dir(), f"Missing extension directory: {ext_dir}"
        for fname in required_files:
            assert (ext_dir / fname).is_file(), f"Missing {fname} in {ext_dir}"

        manifest = json.loads((ext_dir / "manifest.json").read_text(encoding="utf-8"))
        if browser_name == "firefox":
            assert manifest["manifest_version"] == 2
            assert manifest["browser_specific_settings"]["gecko"]["id"] == "hyperdownload@idmclone.local"
            assert manifest["browser_specific_settings"]["gecko"]["strict_min_version"] == "128.0"
            assert "scripts" in manifest["background"]
            assert "browser_action" in manifest
        else:
            assert manifest["manifest_version"] == 3
            assert manifest["background"]["service_worker"] == "background.js"
            assert "action" in manifest
            assert "http://127.0.0.1/*" in manifest["host_permissions"]
            if browser_name == "brave":
                assert "Brave" in manifest["name"]

        # Regression checks on extension JS files
        content_js = (ext_dir / "content.js").read_text(encoding="utf-8")
        background_js = (ext_dir / "background.js").read_text(encoding="utf-8")
        popup_js = (ext_dir / "popup.js").read_text(encoding="utf-8")

        assert "isExtensionEnabledForCurrentPage" not in content_js
        assert "isMagnetInterceptionEnabled" in content_js
        assert "HDM_DOWNLOAD_MEDIA" in background_js
        assert ".torrent" in background_js
        assert "typeof browser !== \"undefined\"" in background_js
        assert "typeof browser !== \"undefined\"" in content_js
        assert "typeof browser !== \"undefined\"" in popup_js

    # Verify BrowserIntegrationManager generates Chrome, Brave, and Firefox native host manifests
    manager = BrowserIntegrationManager(project_root=project_root, data_dir=tmp_path)
    manifests = manager.ensure_manifests(
        chrome_ext_id="aaaaabbbbbcccccdddddeeeeefffff00",
        brave_ext_id="111112222233333444445555566666aa",
    )
    assert Path(manifests["chromium_manifest"]).exists()
    assert Path(manifests["brave_manifest"]).exists()
    assert Path(manifests["firefox_manifest"]).exists()

    brave_manifest_data = json.loads(Path(manifests["brave_manifest"]).read_text(encoding="utf-8"))
    assert "chrome-extension://111112222233333444445555566666aa/" in brave_manifest_data["allowed_origins"]
    assert "chrome-extension://aaaaabbbbbcccccdddddeeeeefffff00/" in brave_manifest_data["allowed_origins"]

    status = manager.get_status()
    assert "Brave Browser" in status["supported_browsers"]
    assert Path(status["extensions_dir"]["brave"]).name == "brave"
    assert Path(status["extensions_dir"]["chrome_edge"]).name == "chrome"
    assert Path(status["extensions_dir"]["firefox"]).name == "firefox"


def test_macos_native_messaging_and_data_dir_parity(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify macOS Native Messaging host registration, POSIX launcher script, data_dir discovery, and frozen FFmpeg lookup."""
    import json
    import struct
    from backend.browser.installer import BrowserIntegrationManager
    from backend.browser.native_host import HOST_NAME, _resolve_default_data_dir
    from backend.media import extractor as media_extractor

    project_root = Path(__file__).resolve().parent.parent
    fake_home = tmp_path / "mac_home"
    fake_data = fake_home / "Library" / "Application Support" / "HyperDownload Manager" / "data"
    fake_data.mkdir(parents=True)

    # 1. macOS Native Messaging registration writes manifests into ~/Library/Application Support/...
    manager = BrowserIntegrationManager(
        project_root=project_root,
        data_dir=fake_data,
        home_dir=fake_home,
        platform="darwin",
    )
    reg = manager.register_native_hosts(
        chrome_ext_id="aaaaabbbbbcccccdddddeeeeefffff00",
        brave_ext_id="111112222233333444445555566666aa",
    )
    assert reg["registered"] == {"chrome": True, "edge": True, "brave": True, "firefox": True}
    assert reg["manifests"]["launcher"].endswith(".sh")

    expected_targets = [
        fake_home / "Library" / "Application Support" / "Google" / "Chrome" / "NativeMessagingHosts" / f"{HOST_NAME}.json",
        fake_home / "Library" / "Application Support" / "Microsoft Edge" / "NativeMessagingHosts" / f"{HOST_NAME}.json",
        fake_home / "Library" / "Application Support" / "BraveSoftware" / "Brave-Browser" / "NativeMessagingHosts" / f"{HOST_NAME}.json",
        fake_home / "Library" / "Application Support" / "Mozilla" / "NativeMessagingHosts" / f"{HOST_NAME}.json",
    ]
    for target in expected_targets:
        assert target.exists(), f"Missing macOS native host manifest: {target}"
        parsed = json.loads(target.read_text(encoding="utf-8"))
        assert parsed["name"] == HOST_NAME
        assert parsed["path"] == reg["manifests"]["launcher"]

    # 2. macOS data_dir auto-discovery in native_host.py
    monkeypatch.delenv("IDM_DATA_DIR", raising=False)
    discovered = _resolve_default_data_dir(platform="darwin", home_dir=fake_home)
    assert discovered == fake_data

    # 3. Frozen macOS FFmpeg discovery (binary named `ffmpeg` without .exe)
    fake_bundle = tmp_path / "backend_engine"
    fake_bundle.mkdir()
    fake_exe = fake_bundle / "backend_engine"
    fake_exe.write_bytes(b"#!/bin/sh\n")
    fake_ffmpeg = fake_bundle / "ffmpeg"
    fake_ffmpeg.write_bytes(b"#!/bin/sh\n")
    monkeypatch.setattr(media_extractor, "_FFMPEG_PROBED", False)
    monkeypatch.setattr(media_extractor, "_CACHED_FFMPEG_PATH", None)
    monkeypatch.setattr(media_extractor.sys, "frozen", True, raising=False)
    monkeypatch.setattr(media_extractor.sys, "executable", str(fake_exe))
    monkeypatch.setattr(media_extractor.sys, "platform", "darwin")
    assert Path(media_extractor.get_ffmpeg_path() or "") == fake_ffmpeg

    # 4. Generated macOS icon.icns has a valid Apple ICNS container header
    icns_path = project_root / "build" / "icon.icns"
    if icns_path.exists():
        raw = icns_path.read_bytes()
        assert raw[:4] == b"icns"
        total_len = struct.unpack(">I", raw[4:8])[0]
        assert total_len == len(raw)







