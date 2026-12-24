"""Main CLI entrypoint for the Python Download Manager backend service.

Supports:
1. Portless stdio IPC (`--stdio-ipc`) with the Electron main process over stdin/stdout pipes.
2. Portless file IPC bus (`data_dir/ipc_bus/`) with the Chrome/Edge/Firefox Native Messaging host.
3. Native Messaging host mode (`--native-host`) when invoked by Chrome/Edge/Firefox from the bundled executable.
4. Optional localhost HTTP fallback with automatic dynamic port fallback if the default port is occupied.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import ssl
import sys
from pathlib import Path

from aiohttp import web

from backend.api.server import create_app
from backend.api.stdio_ipc import (
    IPC_READY_PREFIX,
    run_file_ipc_bus_loop,
    run_stdio_ipc_loop,
)
from backend.browser.native_host import run_native_host_loop
from backend.utils.logger import get_logger, setup_logging

logger = get_logger("main")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="HyperDownload Manager Python Backend")
    parser.add_argument("--host", default=os.environ.get("IDM_BACKEND_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("IDM_BACKEND_PORT", "17650")))
    parser.add_argument("--token", default=os.environ.get("IDM_BACKEND_TOKEN", ""))
    parser.add_argument(
        "--data-dir",
        default=os.environ.get(
            "IDM_DATA_DIR",
            str(Path.home() / ".hyperdownload"),
        ),
    )
    parser.add_argument(
        "--stdio-ipc",
        action="store_true",
        help="Enable portless JSON-RPC IPC over stdin/stdout with the Electron main process.",
    )
    parser.add_argument(
        "--no-http",
        action="store_true",
        help="Run in 100% portless mode without binding any TCP port.",
    )
    parser.add_argument(
        "--native-host",
        action="store_true",
        help="Run as Chrome/Edge/Firefox Native Messaging stdio bridge.",
    )
    parser.add_argument(
        "--ssl-cert",
        default=os.environ.get("HDM_SSL_CERT", ""),
        help="Optional path to PEM TLS certificate for HTTPS/WSS mobile connections.",
    )
    parser.add_argument(
        "--ssl-key",
        default=os.environ.get("HDM_SSL_KEY", ""),
        help="Optional path to PEM TLS private key for HTTPS/WSS mobile connections.",
    )
    parser.add_argument(
        "--cors-origins",
        default=os.environ.get("HDM_CORS_ORIGINS", ""),
        help="Comma-separated list of allowed CORS origins.",
    )
    return parser.parse_args()


def _resolve_project_root() -> Path:
    if getattr(sys, "frozen", False):
        # When compiled into resources/backend_engine/backend_engine.exe, project_root is resources/
        exe_dir = Path(sys.executable).resolve().parent
        if exe_dir.name.lower() == "backend_engine":
            return exe_dir.parent
        return exe_dir
    return Path(__file__).resolve().parent.parent


async def _bind_http_with_fallback(
    runner: web.AppRunner,
    host: str,
    preferred_port: int,
    ssl_context: ssl.SSLContext | None = None,
) -> int:
    """Try binding preferred_port, then 17651..17660, then OS-assigned ephemeral port 0."""
    candidate_ports = [preferred_port] + [p for p in range(17650, 17661) if p != preferred_port] + [0]
    for port in candidate_ports:
        try:
            site = web.TCPSite(runner, host=host, port=port, ssl_context=ssl_context)
            await site.start()
            # Extract actual bound port when port == 0
            server = getattr(site, "_server", None)
            sockets = getattr(server, "sockets", None) if server else None
            if sockets:
                actual_port = int(sockets[0].getsockname()[1])
                return actual_port
            return port
        except OSError as exc:
            logger.warning("Port %s is occupied or unavailable (%s); trying next fallback...", port, exc)
            continue
    return 0


async def async_main(args: argparse.Namespace) -> None:
    data_dir = Path(args.data_dir).resolve()
    data_dir.mkdir(parents=True, exist_ok=True)
    setup_logging(log_dir=data_dir / "logs")

    project_root = _resolve_project_root()
    # Ensure current working directory is writable (never C:\Program Files\...)
    if getattr(sys, "frozen", False):
        try:
            os.chdir(str(data_dir))
        except OSError:
            pass
    db_path = data_dir / "hyperdownload.sqlite3"

    ssl_context: ssl.SSLContext | None = None
    cert_path = str(getattr(args, "ssl_cert", "") or "").strip()
    key_path = str(getattr(args, "ssl_key", "") or "").strip()
    if cert_path and key_path:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        ctx.load_cert_chain(certfile=cert_path, keyfile=key_path)
        ssl_context = ctx

    cors_raw = str(getattr(args, "cors_origins", "") or "").strip()
    cors_origins = [o.strip() for o in cors_raw.split(",") if o.strip()] or None

    app = create_app(
        db_path=db_path,
        project_root=project_root,
        data_dir=data_dir,
        api_token=args.token,
        stdio_ipc=args.stdio_ipc,
        cors_origins=cors_origins,
        tls_enabled=ssl_context is not None,
    )

    runner = web.AppRunner(app, access_log=None)
    await runner.setup()

    bound_port = 0
    if not args.no_http:
        bound_port = await _bind_http_with_fallback(
            runner,
            host=args.host,
            preferred_port=args.port,
            ssl_context=ssl_context,
        )

    endpoint_info = {
        "host": args.host,
        "port": bound_port,
        "stdio_ipc": bool(args.stdio_ipc),
        "tls": ssl_context is not None,
    }
    try:
        (data_dir / "engine_endpoint.json").write_text(
            json.dumps(endpoint_info, indent=2),
            encoding="utf-8",
        )
    except OSError:
        pass

    # Signal readiness to Electron over stdout
    print(f"{IPC_READY_PREFIX}{json.dumps(endpoint_info)}", flush=True)

    tasks: list[asyncio.Task[None]] = [
        asyncio.create_task(run_file_ipc_bus_loop(app, data_dir=data_dir)),
    ]
    if args.stdio_ipc:
        tasks.append(asyncio.create_task(run_stdio_ipc_loop(app)))

    try:
        if args.stdio_ipc:
            # Keep running until stdin closes (when Electron exits)
            await tasks[-1]
        else:
            await asyncio.Event().wait()
    finally:
        for t in tasks:
            t.cancel()
        await runner.cleanup()


def main() -> None:
    if sys.platform == "win32":
        try:
            sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[union-attr]
            sys.stderr.reconfigure(encoding="utf-8")  # type: ignore[union-attr]
        except Exception:
            pass

    # Check if launched as Chrome/Edge/Firefox Native Messaging Host
    # (Chrome passes `chrome-extension://...` as argv[1], Firefox passes path to manifest)
    if "--native-host" in sys.argv:
        data_dir: Path | None = None
        for idx, arg in enumerate(sys.argv):
            if arg == "--data-dir" and idx + 1 < len(sys.argv):
                data_dir = Path(sys.argv[idx + 1]).resolve()
                break
        run_native_host_loop(data_dir=data_dir)
        return

    args = parse_args()
    try:
        asyncio.run(async_main(args))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
