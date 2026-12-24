# HyperDownload Manager

A modern, high-performance desktop download manager built with an **Electron + React + TypeScript + Tailwind CSS** frontend and a self-contained asynchronous **Python 3.11+ (`aiohttp`, `asyncio`, `yt-dlp`, `FFmpeg`, `libtorrent`, `SQLite WAL`)** backend engine.

HyperDownload Manager brings fast multi-connection HTTP downloads, video/audio stream extraction, and BitTorrent/magnet link handling into one cohesive desktop application.

---

## ⬇️ Download & Installation

Pre-built standalone Windows installers are available on the **[Releases](../../releases)** page.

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

1. **Full Production Build (Bundled Python Engine + React UI + Electron Installer):**
   ```bash
   npm run dist:full
   ```
   This command executes:
   - `npm run build:backend`: Packages Python, `aiohttp`, `yt-dlp`, `libtorrent`, and `ffmpeg.exe` into `backend_engine/backend_engine.exe`.
   - `npm run build`: Compiles the React/TypeScript frontend (`dist/`) and Electron main scripts (`dist-electron/`).
   - `electron-builder --win`: Produces the Windows setup installer in `release/` and unpacked binaries in `release/win-unpacked/`.

2. **Package Installer (When Backend is Already Built):**
   ```bash
   npm run dist
   ```

3. **Package Unpacked Directory Only:**
   ```bash
   npm run pack
   ```

4. **Rebuild Only the Backend Engine Binary:**
   ```bash
   npm run build:backend
   ```

---

## 5. Mobile Application (iOS & Android — React Native / Expo)

The mobile companion app lives in `mobile/` and shares domain types, formatters, validators, theme tokens, API client, and WebSocket client with the desktop UI via `shared/`.

### Features
- **Full Parity**: Dashboard with 30s live bandwidth chart & KPIs, Downloads list with category/status filters & expandable live HTTP Range segment inspector, Add URL / Magnet / Checksum modal, `yt-dlp` + FFmpeg Video/Audio Extractor, Queue management & reordering, Scheduler, History (with authenticated save & OS Share Sheet + SHA-256 verification), Browser Integration sync, and Engine Settings.
- **Security Hardening (OWASP MASVS aligned)**:
  - Hardware-backed credential storage (`expo-secure-store`, `WHEN_UNLOCKED_THIS_DEVICE_ONLY`).
  - Short-lived 15-minute HS256 JWT access tokens + 30-day rotating refresh tokens with **server-side reuse detection** and **client-side single-flight refresh mutex**.
  - 30-second single-use WebSocket handshake tickets (`wss://<host>/ws?ticket=...`).
  - Mandatory HTTPS/WSS for remote hosts (optional explicit opt-in for RFC1918 private LAN HTTP).
  - Biometric App Lock (`expo-local-authentication`), screenshot & app-switcher privacy shield (`expo-screen-capture`), `allowBackup: false`, `usesCleartextTraffic: false`, and strict deep-link validation.
  - Active device session viewer with one-tap remote revocation.

### Running & Testing Mobile
```bash
cd mobile
npm install
npm run typecheck
npm test
npx expo start
```

### Enabling TLS on the Backend for Mobile Access
```bash
python -m backend.main --host 0.0.0.0 --port 17650 --token <admin-token> \
  --ssl-cert /path/to/fullchain.pem --ssl-key /path/to/privkey.pem
```
Generate a single-use 5-minute pairing code from the desktop/admin API:
```bash
curl -X POST https://<host>:17650/api/auth/pairing-code -H "X-Auth-Token: <admin-token>"
```



