"""Build script to compile the Python backend engine (including aiohttp, yt-dlp, SQLite,
and bundled FFmpeg binary) into a standalone executable directory (`backend_engine/backend_engine.exe`)
so end-users never need Python or any third-party packages installed.
"""

from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path


def build_standalone_backend() -> None:
    project_root = Path(__file__).resolve().parent.parent
    dist_dir = project_root / "backend_engine_dist"
    work_dir = project_root / "backend_engine_build"
    spec_dir = project_root / "backend_engine_build"
    target_dir = project_root / "backend_engine"

    for d in (dist_dir, work_dir, target_dir):
        if d.exists():
            shutil.rmtree(d, ignore_errors=True)

    work_dir.mkdir(parents=True, exist_ok=True)
    entry_script = project_root / "backend" / "main.py"

    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onedir",
        "--name",
        "backend_engine",
        "--distpath",
        str(dist_dir),
        "--workpath",
        str(work_dir),
        "--specpath",
        str(spec_dir),
        "--paths",
        str(project_root),
        "--collect-submodules",
        "backend",
        "--collect-submodules",
        "aiohttp",
        "--collect-submodules",
        "yt_dlp",
        "--collect-all",
        "libtorrent",
        "--collect-data",
        "imageio_ffmpeg",
        str(entry_script),
    ]

    print(f"[build_backend_exe] Running PyInstaller with {sys.executable}...")
    subprocess.run(cmd, check=True, cwd=str(project_root))

    built_folder = dist_dir / "backend_engine"
    if not built_folder.exists():
        raise RuntimeError(f"Expected PyInstaller output directory not found: {built_folder}")

    shutil.move(str(built_folder), str(target_dir))

    # Bundle msvcp140.dll alongside backend_engine.exe and _internal/libtorrent so Windows machines
    # without Visual C++ Redistributable installed can still load libtorrent cleanly.
    try:
        import libtorrent as _lt

        lt_dir = Path(_lt.__file__).resolve().parent
        for dll in lt_dir.glob("*.dll"):
            shutil.copy2(dll, target_dir / dll.name)
            internal_dir = target_dir / "_internal"
            if internal_dir.exists():
                shutil.copy2(dll, internal_dir / dll.name)
                internal_lt = internal_dir / "libtorrent"
                if internal_lt.exists():
                    shutil.copy2(dll, internal_lt / dll.name)
    except Exception as exc:
        print(f"[build_backend_exe] Warning: could not copy libtorrent companion DLLs: {exc}")

    # Also copy the bundled ffmpeg executable directly into backend_engine/ffmpeg.exe
    try:
        import imageio_ffmpeg

        ffmpeg_src = Path(imageio_ffmpeg.get_ffmpeg_exe())
        if ffmpeg_src.exists():
            ffmpeg_dst = target_dir / ("ffmpeg.exe" if sys.platform == "win32" else "ffmpeg")
            shutil.copy2(ffmpeg_src, ffmpeg_dst)
            print(f"[build_backend_exe] Bundled FFmpeg binary -> {ffmpeg_dst}")
    except Exception as exc:
        print(f"[build_backend_exe] Warning: could not copy ffmpeg binary: {exc}")

    shutil.rmtree(dist_dir, ignore_errors=True)
    shutil.rmtree(work_dir, ignore_errors=True)
    print(f"[build_backend_exe] Successfully built standalone engine at: {target_dir}")


if __name__ == "__main__":
    build_standalone_backend()

