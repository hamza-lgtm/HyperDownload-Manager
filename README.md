# HyperDownload Manager

A modern, high-performance desktop download manager built with an **Electron + React + TypeScript + Tailwind CSS** frontend and a self-contained asynchronous **Python 3.11+ (`aiohttp`, `asyncio`, `yt-dlp`, `FFmpeg`, `libtorrent`, `SQLite WAL`)** backend engine.

HyperDownload Manager brings fast multi-connection HTTP downloads, video/audio stream extraction, and BitTorrent/magnet link handling into one cohesive desktop application.

---

## ⬇️ Download & Installation

Pre-built standalone **macOS** and **Windows** installers are available on the **[Releases](../../releases)** page.

### macOS (Apple Silicon & Intel)
1. Go to **[Releases](../../releases)** on this GitHub repository.
2. Download the installer for your Mac:
   - **Apple Silicon (M1 / M2 / M3 / M4):** `HyperDownload-Manager-1.0.0-mac-arm64.dmg` (or `.zip`)
   - **Intel Mac (x86_64):** `HyperDownload-Manager-1.0.0-mac-x64.dmg` (or `.zip`)
3. Open the `.dmg` and drag **HyperDownload Manager.app** into **Applications**.
4. It bundles the standalone Python engine, FFmpeg, and libtorrent—no extra dependencies required.
   > **First-Launch Gatekeeper Note (unsigned builds):** If macOS says the app cannot be verified, right-click **HyperDownload Manager.app** in Applications and click **Open**, or run:
   > ```bash
   > xattr -dr com.apple.quarantine "/Applications/HyperDownload Manager.app"
   > ```

### Windows (x64)
1. Go to **[Releases](../../releases)** on this GitHub repository.
2. Download the latest `HyperDownload Manager Setup 1.0.0.exe`.
3. Run the installer. It includes all dependencies (Python engine, FFmpeg, and torrent client)—no extra setup or software required.

---

## 1. Key Features

- **Multi-Connection Download Acceleration & Dynamic Work-Stealing**:
  - Probes remote servers via pooled `Range: bytes=0-0` (`206 Partial Content`) and `HEAD` requests.
  - Splits files across up to 32 concurrent HTTP Range connections.
  - Dynamically splits in-flight chunks to keep all connection slots saturated until completion.
  - Automatic fallback to single-connection streaming if Range headers are unsupported.
- **Robust Pause, Resume & Crash Recovery**:
  - Persists byte offsets (`start_byte`, `end_byte`, `downloaded_bytes`) to SQLite WAL storage and `.parts/` staging.
  - Resumes downloads from exact byte boundaries without restarting from zero.
- **Video & Audio Stream Extraction (`yt-dlp` + Bundled `FFmpeg`)**:
  - Inspects media URLs (YouTube, Vimeo, Twitch, etc.) and lists available resolutions, codecs, and stream types.
  - Downloads direct DASH streams via **8–16 parallel HTTP Range connections** (`2 MiB` blocks) with block-level resume support.
  - Automatically merges high-resolution video and AAC audio tracks seamlessly via bundled FFmpeg.
- **Built-in BitTorrent & Magnet Link Engine (`libtorrent`)**:
  - Downloads `magnet:?xt=urn:btih:...` links and `.torrent` files directly inside the application with no third-party client required.
  - DHT, PEX, LSD peer discovery, multi-tier tracker announcements, end-game piece handling, first/last piece priority for media preview, and persistent resume state.
- **Zero-Dependency Bundled Engine & Portless IPC**:
  - Standalone engine bundles Python runtime, dependencies (`aiohttp`, `yt-dlp`, `libtorrent`), and `ffmpeg.exe` into a single binary (`backend_engine.exe`). Users do not need Python or libraries installed.
  - Communicates over **portless `stdio` pipes** and a **local file IPC bus** for the browser Native Messaging host—requiring **zero TCP ports** to avoid firewall prompts and port conflicts.
- **System Tray Background Operation**:
  - Closing the main window keeps HyperDownload Manager active in the Windows System Tray / Hidden Icons menu, allowing background transfers, queues, and browser downloads to proceed uninterrupted.
- **Queue Management & Scheduling**:
  - Configurable download queues with concurrency limits, sequential scheduling, and bandwidth throttling.
  - Built-in scheduler supporting one-off and recurring download schedules.
- **Browser Integration (Chrome, Edge, Brave, Firefox)**:
  - Ready-to-load browser extensions (`extensions/chrome`, `extensions/brave`, and `extensions/firefox`) for automatic download interception, right-click context menus, magnet link handoff, and floating video download panels.
  - Integrated Native Messaging host (`com.hyperdownload.manager`) with one-click setup.
- **Automatic File Organization**:
  - Categorizes downloads into Videos, Music, Documents, Archives, Programs, Images, and Other, routing completed files into dedicated folders.

---

## 2. Architecture Overview

```
downloader/
├── scripts/
│   └── build_backend_exe.py        # PyInstaller standalone backend_engine.exe + FFmpeg builder
├── electron/
│   ├── main.ts                     # Electron Main process, system tray lifecycle, portless stdio IPC
│   └── preload.ts                  # Context-isolated preload bridge (contextIsolation: true)
├── src/
│   ├── components/                 # Reusable UI components & modals
│   │   ├── ui/primitives.tsx       # UI primitives (Button, Badge, Dialog, etc.)
│   │   ├── Sidebar.tsx             # Navigation & category filters
│   │   ├── TopToolbar.tsx          # Primary action toolbar (Add URL, Video Grabber, Resume/Pause All)
│   │   ├── DownloadTable.tsx       # Expandable download list with per-segment visualization
│   │   ├── AddUrlModal.tsx         # New download dialog with live HTTP/Magnet/Media probing
│   │   ├── VideoFormatModal.tsx    # Stream & resolution selector dialog
│   │   ├── RefreshUrlModal.tsx     # Expired link (401/403/410) hot-swap modal
│   │   └── ToastContainer.tsx      # Real-time completion/error notifications
│   ├── pages/                      # Application views (Dashboard, Downloads, Queues, Scheduler, Settings)
│   ├── hooks/
│   │   └── useDownloads.ts         # Central state hook synchronizing IPC/REST API & real-time events
│   ├── services/
│   │   ├── api.ts                  # Portless Electron IPC + HTTP fallback client
│   │   └── websocket.ts            # Real-time event subscriber over Electron IPC / WebSocket
│   ├── types/
│   │   └── index.ts                # Shared TypeScript interfaces
│   └── utils/
│       └── formatters.ts           # Byte, speed, ETA, and date formatters
├── backend/
│   ├── main.py                     # CLI entrypoint for portless stdio IPC, file IPC bus, or HTTP mode
│   ├── core/
│   │   ├── models.py               # Data models for Downloads, Segments, Queues, Schedules
│   │   └── orchestrator.py         # Central coordinator for HTTP, Media, and BitTorrent engines
│   ├── engine/
│   │   ├── http_engine.py          # Multi-connection HTTP Range engine + dynamic work-stealing
│   │   └── torrent_engine.py       # Bundled libtorrent BitTorrent & Magnet engine (DHT/PEX/LSD)
│   ├── media/
│   │   └── extractor.py            # Parallel 8-16 connection HTTP Range media downloader + yt-dlp + FFmpeg
│   ├── queue/
│   │   └── queue_manager.py        # Multi-queue controller with slow/stalled download queue bypass
│   ├── scheduler/
│   │   └── scheduler.py            # Cron/time-window & one-shot download scheduler
│   ├── browser/
│   │   ├── native_host.py          # Chrome/Edge/Firefox stdio Native Messaging host
│   │   └── installer.py            # Windows Registry & manifest installer for com.hyperdownload.app
│   ├── database/
│   │   └── db.py                   # High-throughput SQLite WAL persistence layer
│   ├── api/
│   │   ├── auth.py                 # Authentication middleware
│   │   ├── stdio_ipc.py            # Portless stdin/stdout & file-bus IPC bridge
│   │   ├── websocket_manager.py    # Real-time event broadcaster
│   │   └── server.py               # aiohttp route handlers
│   └── utils/
│       ├── logger.py               # Structured logging
│       ├── network.py              # URL/Magnet parsing, SpeedMonitor, SpeedLimiter
│       └── organizer.py            # Automatic category classification & directory routing
├── extensions/
│   ├── chrome/                     # Manifest V3 extension for Google Chrome & Microsoft Edge
│   ├── brave/                      # Manifest V3 extension for Brave Browser
│   └── firefox/                    # WebExtension for Mozilla Firefox
└── tests/
    └── test_backend.py             # Comprehensive unit & integration test suite
```

---

## 3. Getting Started & Development

### Prerequisites (For Development & Building)
- **Python 3.11–3.13** (`pip install -r requirements.txt pyinstaller`)
- **Node.js 18+** and **npm** (`npm install`)

> **PowerShell Environment Note:** If `node` or `python` are installed in non-standard paths, make sure they are accessible in your `$env:PATH`.

### Running in Development

1. **Build Frontend + Electron and Launch:**
   ```bash
   npm start
   ```

2. **Run Vite Frontend Dev Server (Hot Reload UI):**
   ```bash
   npm run dev:vite
   ```

3. **Run Backend Test Suite:**
   ```bash
   npm test
   # or with pytest directly:
   python -m pytest tests/test_backend.py -v
   ```

---

## 4. Building the Standalone Application

### macOS (DMG & ZIP for Apple Silicon / Intel)
1. **Full macOS Production Build (Icons + Bundled Python Engine + React UI + Electron `.dmg`/`.zip`):**
   ```bash
   npm run dist:mac:full
   ```
   Or target a specific architecture on macOS:
   ```bash
   npm run generate:icons
   TARGET_ARCH=arm64 npm run build:backend:mac
   npm run dist:mac:arm64   # or npm run dist:mac:x64 for Intel
   ```
   Outputs `.dmg`, `.zip`, and `.blockmap` installers to `release/`.

### Windows (NSIS Setup `.exe`)
1. **Full Production Build (Bundled Python Engine + React UI + Electron Installer):**
   ```bash
   npm run dist:full
   ```
   This command executes:
   - `npm run build:backend`: Packages Python, `aiohttp`, `yt-dlp`, `libtorrent`, and `ffmpeg.exe` into `backend_engine/backend_engine.exe`.
   - `npm run build:desktop`: Compiles the React/TypeScript frontend (`dist/`) and Electron main scripts (`dist-electron/`).
   - `electron-builder --win`: Produces the Windows setup installer in `release/` and unpacked binaries in `release/win-unpacked/`.

2. **Package Installer (When Backend is Already Built):**
   ```bash
   npm run dist          # Windows
   npm run dist:mac      # macOS
   ```

3. **Package Unpacked Directory Only:**
   ```bash
   npm run pack          # Current OS
   npm run pack:mac      # macOS .app bundle
   ```

4. **Rebuild Only the Backend Engine Binary:**
   ```bash
   npm run build:backend       # Windows
   npm run build:backend:mac   # macOS
   ```


