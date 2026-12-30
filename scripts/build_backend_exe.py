"""Build script to compile the Python backend engine (including aiohttp, yt-dlp, SQLite,
libtorrent, and bundled FFmpeg binary) into a standalone executable directory
(`backend_engine/backend_engine` on macOS/Linux or `backend_engine/backend_engine.exe` on Windows)
so end-users never need Python or any third-party packages installed.
"""

from __future__ import annotations

import os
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
        "--hidden-import",
        "libtorrent",
        "--collect-all",
        "libtorrent",
        "--collect-data",
        "imageio_ffmpeg",
    ]

    # Optional macOS target architecture flag (e.g., TARGET_ARCH=arm64, x86_64, or universal2)
    target_arch = os.environ.get("TARGET_ARCH", "").strip()
    if sys.platform == "darwin" and target_arch:
        cmd.extend(["--target-arch", target_arch])

    cmd.append(str(entry_script))

    print(f"[build_backend_exe] Running PyInstaller ({sys.platform}) with {sys.executable}...")
    subprocess.run(cmd, check=True, cwd=str(project_root))

    built_folder = dist_dir / "backend_engine"
    if not built_folder.exists():
        raise RuntimeError(f"Expected PyInstaller output directory not found: {built_folder}")

    shutil.move(str(built_folder), str(target_dir))

    # Copy companion native libraries for libtorrent (Windows DLLs, macOS dylibs, Linux .so).
    # Guard against flat site-packages layouts (e.g., conda-forge installs libtorrent.*.so directly
    # into site-packages/) so we never copy unrelated packages' shared libraries.
    try:
        import libtorrent as _lt

        lt_file = Path(_lt.__file__).resolve()
        lt_dir = lt_file.parent
        is_dedicated_pkg_dir = lt_dir.name == "libtorrent"
        if sys.platform == "win32":
            lib_patterns = ("*.dll",) if is_dedicated_pkg_dir else ("*libtorrent*.dll", "*torrent*.dll")
        else:
            lib_patterns = ("*.dylib", "*.so*") if is_dedicated_pkg_dir else ("*libtorrent*.dylib", "*libtorrent*.so*")
        internal_dir = target_dir / "_internal"
        internal_lt = internal_dir / "libtorrent"
        for pattern in lib_patterns:
            for lib_file in lt_dir.glob(pattern):
                if lib_file.is_file():
                    shutil.copy2(lib_file, target_dir / lib_file.name)
                    if internal_dir.exists():
                        shutil.copy2(lib_file, internal_dir / lib_file.name)
                        if internal_lt.exists():
                            shutil.copy2(lib_file, internal_lt / lib_file.name)
    except Exception as exc:
        print(f"[build_backend_exe] Warning: could not copy libtorrent companion libraries: {exc}")

    # Copy the bundled ffmpeg executable directly into backend_engine/ffmpeg(.exe)
    try:
        import imageio_ffmpeg

        ffmpeg_src = Path(imageio_ffmpeg.get_ffmpeg_exe())
        if ffmpeg_src.exists():
            ffmpeg_dst = target_dir / ("ffmpeg.exe" if sys.platform == "win32" else "ffmpeg")
            shutil.copy2(ffmpeg_src, ffmpeg_dst)
            if sys.platform != "win32":
                ffmpeg_dst.chmod(0o755)
            print(f"[build_backend_exe] Bundled FFmpeg binary -> {ffmpeg_dst}")
    except Exception as exc:
        print(f"[build_backend_exe] Warning: could not copy ffmpeg binary: {exc}")

    # Verify executable exists and is runnable on POSIX
    exe_path = target_dir / ("backend_engine.exe" if sys.platform == "win32" else "backend_engine")
    if not exe_path.exists():
        raise RuntimeError(f"Expected compiled backend executable missing: {exe_path}")
    if sys.platform != "win32":
        exe_path.chmod(0o755)

    shutil.rmtree(dist_dir, ignore_errors=True)
    shutil.rmtree(work_dir, ignore_errors=True)
    print(f"[build_backend_exe] Successfully built standalone engine at: {exe_path}")


if __name__ == "__main__":
    build_standalone_backend()
