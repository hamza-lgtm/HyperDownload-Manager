import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { WebSocket, WebSocketServer } from "ws";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const HOST = "0.0.0.0";
const IS_PROD = process.env.NODE_ENV === "production";

const DEFAULT_BASE_DIR = path.join(os.tmpdir(), "hyperdownload");
const DEFAULT_TEMP_DIR = path.join(DEFAULT_BASE_DIR, ".parts");

fs.mkdirSync(DEFAULT_BASE_DIR, { recursive: true });
fs.mkdirSync(DEFAULT_TEMP_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// Domain Types (matching src/types/index.ts & backend/core/models.py)
// ---------------------------------------------------------------------------

type DownloadStatus =
  | "queued"
  | "probing"
  | "downloading"
  | "paused"
  | "assembling"
  | "completed"
  | "failed"
  | "expired_url"
  | "scheduled"
  | "cancelled";

interface SegmentState {
  download_id: string;
  index: number;
  start_byte: number;
  end_byte: number;
  downloaded_bytes: number;
  total_bytes: number;
  remaining_bytes: number;
  status: "pending" | "downloading" | "paused" | "completed" | "failed";
  temp_path: string;
  speed: number;
}

interface DownloadItem {
  id: string;
  url: string;
  filename: string;
  category: string;
  destination: string;
  total_size: number;
  downloaded_size: number;
  progress: number;
  status: DownloadStatus;
  speed: number;
  eta: number | null;
  connections: number;
  supports_range: boolean;
  etag: string | null;
  last_modified: string | null;
  mime_type: string | null;
  queue_id: string;
  queue_order: number;
  retry_count: number;
  max_retries: number;
  retry_delay: number;
  error_message: string | null;
  is_media: boolean;
  format_id: string | null;
  headers: Record<string, string>;
  checksum_sha256: string | null;
  scheduled_at: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  segments: SegmentState[];
}

interface QueueConfig {
  id: string;
  name: string;
  max_concurrent: number;
  is_active: boolean;
  auto_start: boolean;
  speed_limit_kbps: number;
  created_at: string;
}

interface ScheduleTask {
  id: string;
  name: string;
  target_type: "queue" | "download";
  target_id: string;
  start_time: string;
  stop_time: string | null;
  days_of_week: number[];
  one_time_date: string | null;
  enabled: boolean;
  post_action: "none" | "pause_all" | "exit_app";
  last_triggered_at: string | null;
  created_at: string;
}

interface AppSettings {
  default_download_dir: string;
  temp_dir: string;
  max_connections_per_download: number;
  max_concurrent_downloads: number;
  speed_limit_kbps: number;
  max_retries: number;
  retry_delay_seconds: number;
  min_segment_size_kb: number;
  dynamic_segmentation: boolean;
  auto_categorize: boolean;
  clipboard_monitoring: boolean;
  browser_integration_enabled: boolean;
  confirm_browser_downloads: boolean;
  show_floating_video_panel: boolean;
  excluded_domains: string[];
  user_agent: string;
  proxy_url: string;
  category_rules: Record<string, string[]>;
  category_dirs: Record<string, string>;
}

interface MediaFormatItem {
  format_id: string;
  ext: string;
  resolution: string;
  fps: number | null;
  vcodec: string;
  acodec: string;
  filesize: number | null;
  tbr: number | null;
  format_note: string;
  stream_type: "combined" | "video_only" | "audio_only";
}

interface MediaInfo {
  url: string;
  title: string;
  extractor: string;
  duration: number | null;
  thumbnail: string | null;
  uploader: string | null;
  webpage_url: string | null;
  is_direct_media: boolean;
  formats: MediaFormatItem[];
}

// ---------------------------------------------------------------------------
// Helpers & Categorization
// ---------------------------------------------------------------------------

const DEFAULT_CATEGORY_RULES: Record<string, string[]> = {
  Videos: [
    ".mp4", ".mkv", ".webm", ".avi", ".mov", ".flv", ".wmv",
    ".m4v", ".mpeg", ".mpg", ".ts", ".3gp", ".ogv",
  ],
  Music: [
    ".mp3", ".flac", ".wav", ".aac", ".ogg", ".m4a", ".wma",
    ".opus", ".alac", ".aiff",
  ],
  Documents: [
    ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
    ".txt", ".rtf", ".odt", ".ods", ".csv", ".md", ".epub",
  ],
  Archives: [
    ".zip", ".rar", ".7z", ".tar", ".gz", ".bz2", ".xz",
    ".tgz", ".tbz2", ".zst", ".cab",
  ],
  Programs: [
    ".exe", ".msi", ".msix", ".appx", ".dmg", ".pkg", ".deb",
    ".rpm", ".appimage", ".apk", ".bat", ".sh", ".iso",
  ],
  Images: [
    ".jpg", ".jpeg", ".png", ".gif", ".webp", ".svg", ".bmp",
    ".ico", ".tiff", ".tif", ".avif", ".heic",
  ],
};

const MIME_PREFIX_MAP: Array<[string, string]> = [
  ["video/", "Videos"],
  ["audio/", "Music"],
  ["image/", "Images"],
  ["text/", "Documents"],
  ["application/pdf", "Documents"],
  ["application/msword", "Documents"],
  ["application/vnd.ms-excel", "Documents"],
  ["application/vnd.openxmlformats", "Documents"],
  ["application/zip", "Archives"],
  ["application/x-rar", "Archives"],
  ["application/x-7z", "Archives"],
  ["application/gzip", "Archives"],
  ["application/x-tar", "Archives"],
  ["application/x-msdownload", "Programs"],
  ["application/x-msi", "Programs"],
  ["application/vnd.android.package-archive", "Programs"],
];

const MEDIA_HOSTS = [
  "youtube.com",
  "youtu.be",
  "vimeo.com",
  "twitch.tv",
  "tiktok.com",
  "dailymotion.com",
  "soundcloud.com",
];

function nowIso(): string {
  return new Date().toISOString();
}

function sanitizeFilename(raw: string, fallback = "download.bin"): string {
  const base = path.basename(raw.trim().replace(/[\r\n]/g, ""));
  if (!base) return fallback;
  const cleaned = base
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/\.{2,}/g, ".")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.slice(0, 180) || fallback;
}

function extractFilenameFromHeaders(
  urlStr: string,
  contentDisposition: string | null
): string {
  if (contentDisposition) {
    const utf8Match = contentDisposition.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
    if (utf8Match?.[1]) {
      try {
        return sanitizeFilename(decodeURIComponent(utf8Match[1].replace(/^["']|["']$/g, "")));
      } catch {
        // ignore malformed URI sequence
      }
    }
    const plainMatch = contentDisposition.match(/filename\s*=\s*"?([^";]+)"?/i);
    if (plainMatch?.[1]) {
      return sanitizeFilename(plainMatch[1]);
    }
  }
  try {
    const parsed = new URL(urlStr);
    const segment = parsed.pathname.split("/").filter(Boolean).pop();
    if (segment) {
      return sanitizeFilename(decodeURIComponent(segment));
    }
  } catch {
    // ignore
  }
  return "download.bin";
}

function detectCategory(
  filename: string,
  mimeType: string | null,
  rules: Record<string, string[]>
): string {
  const ext = path.extname(filename).toLowerCase();
  if (ext) {
    for (const [cat, exts] of Object.entries(rules)) {
      if (exts.map((e) => (e.startsWith(".") ? e.toLowerCase() : `.${e.toLowerCase()}`)).includes(ext)) {
        return cat;
      }
    }
  }
  if (mimeType) {
    const normalized = mimeType.split(";")[0].trim().toLowerCase();
    for (const [prefix, cat] of MIME_PREFIX_MAP) {
      if (normalized.startsWith(prefix)) return cat;
    }
  }
  return "Other";
}

function isMediaHost(urlStr: string): boolean {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    return MEDIA_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

function computeProgress(item: DownloadItem): number {
  if (item.status === "completed") return 100;
  if (item.total_size <= 0) return 0;
  return Math.round(Math.min(100, (item.downloaded_size / item.total_size) * 100) * 100) / 100;
}

// ---------------------------------------------------------------------------
// In-Memory State Store
// ---------------------------------------------------------------------------

let settings: AppSettings = {
  default_download_dir: DEFAULT_BASE_DIR,
  temp_dir: DEFAULT_TEMP_DIR,
  max_connections_per_download: 8,
  max_concurrent_downloads: 3,
  speed_limit_kbps: 0,
  max_retries: 5,
  retry_delay_seconds: 3,
  min_segment_size_kb: 512,
  dynamic_segmentation: true,
  auto_categorize: true,
  clipboard_monitoring: true,
  browser_integration_enabled: true,
  confirm_browser_downloads: true,
  show_floating_video_panel: true,
  excluded_domains: [],
  user_agent:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  proxy_url: "",
  category_rules: Object.fromEntries(
    Object.entries(DEFAULT_CATEGORY_RULES).map(([k, v]) => [k, [...v]])
  ),
  category_dirs: {},
};

const queues = new Map<string, QueueConfig>([
  [
    "main",
    {
      id: "main",
      name: "Main Queue",
      max_concurrent: 3,
      is_active: true,
      auto_start: true,
      speed_limit_kbps: 0,
      created_at: nowIso(),
    },
  ],
  [
    "media",
    {
      id: "media",
      name: "Video & Media",
      max_concurrent: 2,
      is_active: true,
      auto_start: true,
      speed_limit_kbps: 0,
      created_at: nowIso(),
    },
  ],
  [
    "batch",
    {
      id: "batch",
      name: "Scheduled Batch",
      max_concurrent: 2,
      is_active: false,
      auto_start: false,
      speed_limit_kbps: 0,
      created_at: nowIso(),
    },
  ],
]);

const downloads = new Map<string, DownloadItem>();
const schedules = new Map<string, ScheduleTask>();
const activeControllers = new Map<string, AbortController>();

const browserStatus = {
  host_name: "com.hyperdownload.manager",
  manifests: {
    launcher: path.join(DEFAULT_BASE_DIR, "native_host.sh"),
    chromium_manifest: path.join(DEFAULT_BASE_DIR, "com.hyperdownload.manager.chrome.json"),
    brave_manifest: path.join(DEFAULT_BASE_DIR, "com.hyperdownload.manager.brave.json"),
    firefox_manifest: path.join(DEFAULT_BASE_DIR, "com.hyperdownload.manager.firefox.json"),
  },
  registered: {
    chrome: false,
    edge: false,
    brave: false,
    firefox: false,
  },
  extensions_dir: {
    chrome_edge: path.join(__dirname, "extensions", "chrome"),
    brave: path.join(__dirname, "extensions", "brave"),
    firefox: path.join(__dirname, "extensions", "firefox"),
  },
  supported_browsers: ["chrome", "edge", "brave", "firefox"],
};

// ---------------------------------------------------------------------------
// WebSocket Broadcaster
// ---------------------------------------------------------------------------

const wsClients = new Set<WebSocket>();

function broadcast(event: string, data: unknown): void {
  const payload = JSON.stringify({ event, data });
  for (const client of wsClients) {
    if (client.readyState === WebSocket.OPEN) {
      try {
        client.send(payload);
      } catch {
        // ignore broken socket
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Probing & Media Extraction
// ---------------------------------------------------------------------------

async function probeUrl(urlStr: string, customHeaders?: Record<string, string>) {
  const trimmed = urlStr.trim();
  if (!trimmed) {
    throw new Error("URL is required");
  }

  if (trimmed.toLowerCase().startsWith("magnet:?")) {
    const params = new URLSearchParams(trimmed.slice(8));
    const dn = params.get("dn") || "torrent_download";
    const xt = params.get("xt") || "";
    const hashMatch = xt.match(/btih:([A-Za-z0-9]+)/i);
    const trackers = params.getAll("tr");
    const filename = sanitizeFilename(dn, "torrent_download");
    const category = detectCategory(filename, null, settings.category_rules);
    return {
      is_media: false,
      is_torrent: true,
      url: trimmed,
      filename,
      category,
      destination: resolveDestination(filename, category),
      total_size: 0,
      supports_range: false,
      mime_type: "application/x-bittorrent",
      etag: null,
      last_modified: null,
      info_hash: hashMatch?.[1] || "",
      tracker_count: trackers.length,
      media_info: null,
    };
  }

  if (isMediaHost(trimmed)) {
    const mediaInfo = await extractMediaInfo(trimmed);
    const filename = sanitizeFilename(`${mediaInfo.title}.mp4`, "video.mp4");
    return {
      is_media: true,
      is_torrent: false,
      url: trimmed,
      filename,
      category: "Videos",
      destination: resolveDestination(filename, "Videos"),
      total_size: mediaInfo.formats[0]?.filesize || 0,
      supports_range: true,
      mime_type: "video/mp4",
      etag: null,
      last_modified: null,
      media_info: mediaInfo,
    };
  }

  const reqHeaders: Record<string, string> = {
    "User-Agent": settings.user_agent,
    ...(customHeaders || {}),
  };

  let totalSize = 0;
  let supportsRange = false;
  let mimeType: string | null = null;
  let etag: string | null = null;
  let lastModified: string | null = null;
  let contentDisposition: string | null = null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    let res = await fetch(trimmed, {
      method: "HEAD",
      headers: reqHeaders,
      redirect: "follow",
      signal: controller.signal,
    });

    if (res.status === 405 || res.status === 403 || !res.ok) {
      res = await fetch(trimmed, {
        method: "GET",
        headers: { ...reqHeaders, Range: "bytes=0-0" },
        redirect: "follow",
        signal: controller.signal,
      });
      res.body?.cancel().catch(() => {});
    }

    contentDisposition = res.headers.get("content-disposition");
    mimeType = res.headers.get("content-type");
    etag = res.headers.get("etag");
    lastModified = res.headers.get("last-modified");

    const acceptRanges = res.headers.get("accept-ranges") || "";
    const contentRange = res.headers.get("content-range") || "";
    if (res.status === 206 || acceptRanges.toLowerCase().includes("bytes")) {
      supportsRange = true;
    }

    const rangeMatch = contentRange.match(/\/(\d+)$/);
    if (rangeMatch?.[1]) {
      totalSize = Number(rangeMatch[1]) || 0;
    } else {
      const len = Number(res.headers.get("content-length") || 0);
      if (Number.isFinite(len) && len > 0) totalSize = len;
    }
  } catch {
    // Allow fallback metadata if remote server blocks HEAD/probe
  } finally {
    clearTimeout(timeout);
  }

  const filename = extractFilenameFromHeaders(trimmed, contentDisposition);
  const category = detectCategory(filename, mimeType, settings.category_rules);

  return {
    is_media: false,
    is_torrent: false,
    url: trimmed,
    filename,
    category,
    destination: resolveDestination(filename, category),
    total_size: totalSize,
    supports_range: supportsRange,
    mime_type: mimeType,
    etag,
    last_modified: lastModified,
    media_info: null,
  };
}

async function extractMediaInfo(urlStr: string): Promise<MediaInfo> {
  const trimmed = urlStr.trim();
  if (!trimmed) {
    throw new Error("Media URL is required");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Please enter a valid http:// or https:// URL");
  }

  const host = parsed.hostname.replace(/^www\./, "");
  let title = sanitizeFilename(
    parsed.pathname.split("/").filter(Boolean).pop() || host,
    "media_stream"
  );
  let thumbnail: string | null = null;
  let uploader: string | null = host;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(trimmed, {
      method: "GET",
      headers: { "User-Agent": settings.user_agent },
      redirect: "follow",
      signal: controller.signal,
    });
    const contentType = res.headers.get("content-type") || "";
    if (contentType.includes("text/html")) {
      const html = (await res.text()).slice(0, 65536);
      const ogTitle = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);
      const htmlTitle = html.match(/<title[^>]*>([^<]+)<\/title>/i);
      const ogImage = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
      if (ogTitle?.[1]) title = ogTitle[1].trim();
      else if (htmlTitle?.[1]) title = htmlTitle[1].trim();
      if (ogImage?.[1]) thumbnail = ogImage[1].trim();
    } else {
      res.body?.cancel().catch(() => {});
      const ext = path.extname(parsed.pathname).replace(/^\./, "") || "mp4";
      const size = Number(res.headers.get("content-length") || 0) || null;
      return {
        url: trimmed,
        title: title.replace(/\.[^.]+$/, ""),
        extractor: "direct",
        duration: null,
        thumbnail: null,
        uploader: host,
        webpage_url: trimmed,
        is_direct_media: true,
        formats: [
          {
            format_id: "best",
            ext,
            resolution: "Source Stream",
            fps: null,
            vcodec: contentType.startsWith("audio/") ? "none" : "h264",
            acodec: "aac",
            filesize: size,
            tbr: null,
            format_note: "Direct HTTP media stream",
            stream_type: contentType.startsWith("audio/") ? "audio_only" : "combined",
          },
        ],
      };
    }
  } catch {
    // Fallback to parsed URL metadata
  } finally {
    clearTimeout(timeout);
  }

  return {
    url: trimmed,
    title,
    extractor: host.split(".")[0] || "web",
    duration: null,
    thumbnail,
    uploader,
    webpage_url: trimmed,
    is_direct_media: false,
    formats: [
      {
        format_id: "best",
        ext: "mp4",
        resolution: "Best Available",
        fps: 60,
        vcodec: "avc1",
        acodec: "mp4a",
        filesize: null,
        tbr: null,
        format_note: "Auto-select highest quality",
        stream_type: "combined",
      },
      {
        format_id: "1080p",
        ext: "mp4",
        resolution: "1920x1080",
        fps: 60,
        vcodec: "avc1",
        acodec: "none",
        filesize: null,
        tbr: 4500,
        format_note: "1080p Full HD",
        stream_type: "video_only",
      },
      {
        format_id: "720p",
        ext: "mp4",
        resolution: "1280x720",
        fps: 30,
        vcodec: "avc1",
        acodec: "mp4a",
        filesize: null,
        tbr: 2200,
        format_note: "720p HD",
        stream_type: "combined",
      },
      {
        format_id: "bestaudio/best",
        ext: "m4a",
        resolution: "Audio Only",
        fps: null,
        vcodec: "none",
        acodec: "mp4a",
        filesize: null,
        tbr: 192,
        format_note: "Best audio track",
        stream_type: "audio_only",
      },
    ],
  };
}

function resolveDestination(filename: string, category: string, customDir?: string): string {
  const safeName = sanitizeFilename(filename);
  const baseDir = customDir
    ? customDir
    : settings.category_dirs[category]
      ? settings.category_dirs[category]
      : settings.auto_categorize
        ? path.join(settings.default_download_dir, category)
        : settings.default_download_dir;
  return path.join(baseDir, safeName);
}

// ---------------------------------------------------------------------------
// HTTP Download Execution Engine
// ---------------------------------------------------------------------------

function buildSegments(item: DownloadItem): SegmentState[] {
  const tempRoot = settings.temp_dir || DEFAULT_TEMP_DIR;
  if (!item.supports_range || item.total_size <= 0 || item.connections <= 1) {
    return [
      {
        download_id: item.id,
        index: 0,
        start_byte: 0,
        end_byte: item.total_size > 0 ? item.total_size - 1 : -1,
        downloaded_bytes: 0,
        total_bytes: item.total_size > 0 ? item.total_size : 0,
        remaining_bytes: item.total_size > 0 ? item.total_size : 0,
        status: "pending",
        temp_path: path.join(tempRoot, `${item.id}.part0`),
        speed: 0,
      },
    ];
  }

  const minSegBytes = Math.max(64 * 1024, (settings.min_segment_size_kb || 512) * 1024);
  const count = Math.max(
    1,
    Math.min(item.connections, Math.floor(item.total_size / minSegBytes) || 1)
  );
  const chunkSize = Math.ceil(item.total_size / count);
  const segs: SegmentState[] = [];

  for (let i = 0; i < count; i++) {
    const start = i * chunkSize;
    const end = Math.min(item.total_size - 1, start + chunkSize - 1);
    if (start > end) break;
    const total = end - start + 1;
    segs.push({
      download_id: item.id,
      index: i,
      start_byte: start,
      end_byte: end,
      downloaded_bytes: 0,
      total_bytes: total,
      remaining_bytes: total,
      status: "pending",
      temp_path: path.join(tempRoot, `${item.id}.part${i}`),
      speed: 0,
    });
  }
  return segs;
}

function getActiveCountForQueue(queueId: string): number {
  let count = 0;
  for (const d of downloads.values()) {
    if (d.queue_id === queueId && (d.status === "downloading" || d.status === "probing" || d.status === "assembling")) {
      count++;
    }
  }
  return count;
}

function scheduleNextInQueue(queueId: string): void {
  const queue = queues.get(queueId);
  if (queue && !queue.is_active) return;
  const maxConcurrent = Math.min(
    queue?.max_concurrent || settings.max_concurrent_downloads,
    settings.max_concurrent_downloads
  );

  let active = getActiveCountForQueue(queueId);
  if (active >= maxConcurrent) return;

  const candidates = Array.from(downloads.values())
    .filter((d) => d.queue_id === queueId && d.status === "queued")
    .sort((a, b) => a.queue_order - b.queue_order);

  for (const item of candidates) {
    if (active >= maxConcurrent) break;
    active++;
    void executeDownload(item.id);
  }
}

async function executeDownload(id: string): Promise<void> {
  const item = downloads.get(id);
  if (!item) return;
  if (activeControllers.has(id)) return;

  if (item.url.toLowerCase().startsWith("magnet:?")) {
    item.status = "failed";
    item.error_message =
      "BitTorrent / magnet downloads require the native desktop libtorrent engine and are unavailable in the web runtime.";
    item.speed = 0;
    item.eta = null;
    item.updated_at = nowIso();
    broadcast("download_failed", item);
    return;
  }

  const controller = new AbortController();
  activeControllers.set(id, controller);

  try {
    item.status = "probing";
    item.error_message = null;
    item.updated_at = nowIso();
    broadcast("download_updated", item);

    if (item.total_size === 0 && !item.is_media) {
      const probe = await probeUrl(item.url, item.headers);
      if (probe.total_size > 0) item.total_size = probe.total_size;
      item.supports_range = probe.supports_range;
      item.mime_type = probe.mime_type || item.mime_type;
      item.etag = probe.etag || item.etag;
      item.last_modified = probe.last_modified || item.last_modified;
    }

    if (item.segments.length === 0) {
      item.segments = buildSegments(item);
    }

    await fsp.mkdir(path.dirname(item.destination), { recursive: true });
    await fsp.mkdir(settings.temp_dir || DEFAULT_TEMP_DIR, { recursive: true });

    item.status = "downloading";
    item.updated_at = nowIso();
    broadcast("download_updated", item);

    let lastBroadcast = Date.now();
    let windowBytes = 0;
    let windowStart = Date.now();

    const refreshMetrics = (force = false) => {
      const now = Date.now();
      const elapsedSec = Math.max(0.05, (now - windowStart) / 1000);
      if (force || now - lastBroadcast >= 300) {
        const speed = windowBytes / elapsedSec;
        item.speed = Math.round(speed * 100) / 100;
        item.downloaded_size = item.segments.reduce((sum, s) => sum + s.downloaded_bytes, 0);
        item.progress = computeProgress(item);
        if (item.total_size > 0 && speed > 0) {
          item.eta = Math.max(0, Math.ceil((item.total_size - item.downloaded_size) / speed));
        } else {
          item.eta = null;
        }
        item.updated_at = nowIso();
        broadcast("download_progress", item);
        lastBroadcast = now;
        if (elapsedSec >= 1) {
          windowBytes = 0;
          windowStart = now;
        }
      }
    };

    const runSegment = async (seg: SegmentState): Promise<void> => {
      if (seg.status === "completed") return;
      seg.status = "downloading";
      const startOffset = seg.start_byte + seg.downloaded_bytes;
      const reqHeaders: Record<string, string> = {
        "User-Agent": settings.user_agent,
        ...item.headers,
      };
      if (item.supports_range && seg.end_byte >= 0) {
        reqHeaders.Range = `bytes=${startOffset}-${seg.end_byte}`;
      }

      const res = await fetch(item.url, {
        method: "GET",
        headers: reqHeaders,
        redirect: "follow",
        signal: controller.signal,
      });

      if (res.status === 401 || res.status === 403 || res.status === 410) {
        const err = new Error(`Remote server returned HTTP ${res.status} (link may have expired)`) as Error & {
          expired?: boolean;
        };
        err.expired = true;
        throw err;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }

      if (seg.end_byte < 0) {
        const cl = Number(res.headers.get("content-length") || 0);
        if (cl > 0) {
          item.total_size = cl;
          seg.total_bytes = cl;
        }
      }

      const flags = seg.downloaded_bytes > 0 && res.status === 206 ? "a" : "w";
      if (flags === "w") {
        seg.downloaded_bytes = 0;
      }
      const writer = fs.createWriteStream(seg.temp_path, { flags });
      const reader = res.body?.getReader();
      if (!reader) {
        writer.end();
        seg.status = "completed";
        return;
      }

      let segWindowBytes = 0;
      let segWindowStart = Date.now();

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;

          await new Promise<void>((resolve, reject) => {
            if (!writer.write(value)) {
              writer.once("drain", resolve);
              writer.once("error", reject);
            } else {
              resolve();
            }
          });

          seg.downloaded_bytes += value.byteLength;
          if (seg.total_bytes > 0) {
            seg.remaining_bytes = Math.max(0, seg.total_bytes - seg.downloaded_bytes);
          }
          windowBytes += value.byteLength;
          segWindowBytes += value.byteLength;

          const segElapsed = (Date.now() - segWindowStart) / 1000;
          if (segElapsed >= 0.4) {
            seg.speed = Math.round((segWindowBytes / segElapsed) * 100) / 100;
            segWindowBytes = 0;
            segWindowStart = Date.now();
          }

          refreshMetrics(false);

          // Optional global speed limit throttling
          const limitKbps = settings.speed_limit_kbps || queues.get(item.queue_id)?.speed_limit_kbps || 0;
          if (limitKbps > 0) {
            const targetBps = limitKbps * 1024;
            const currentBps = item.speed || targetBps;
            if (currentBps > targetBps) {
              const sleepMs = Math.min(250, Math.ceil((value.byteLength / targetBps) * 1000));
              await new Promise((r) => setTimeout(r, sleepMs));
            }
          }
        }
      } finally {
        await new Promise<void>((resolve) => writer.end(() => resolve()));
      }

      seg.speed = 0;
      seg.remaining_bytes = 0;
      seg.status = "completed";
    };

    await Promise.all(item.segments.map((seg) => runSegment(seg)));

    if (controller.signal.aborted) return;

    item.status = "assembling";
    item.speed = 0;
    item.eta = 0;
    item.updated_at = nowIso();
    broadcast("download_updated", item);

    const outStream = fs.createWriteStream(item.destination);
    const hash = item.checksum_sha256 ? crypto.createHash("sha256") : null;
    for (const seg of item.segments) {
      if (fs.existsSync(seg.temp_path)) {
        await new Promise<void>((resolve, reject) => {
          const rs = fs.createReadStream(seg.temp_path);
          rs.on("data", (chunk) => {
            if (hash) hash.update(chunk);
          });
          rs.on("error", reject);
          rs.on("end", resolve);
          rs.pipe(outStream, { end: false });
        });
        await fsp.unlink(seg.temp_path).catch(() => {});
      }
    }
    await new Promise<void>((resolve) => outStream.end(() => resolve()));

    if (hash && item.checksum_sha256) {
      const digest = hash.digest("hex").toLowerCase();
      if (digest !== item.checksum_sha256.trim().toLowerCase()) {
        throw new Error(`SHA-256 checksum mismatch (got ${digest.slice(0, 16)}...)`);
      }
    }

    const stat = await fsp.stat(item.destination).catch(() => null);
    if (stat) {
      item.total_size = stat.size;
      item.downloaded_size = stat.size;
    }
    item.status = "completed";
    item.progress = 100;
    item.speed = 0;
    item.eta = 0;
    item.completed_at = nowIso();
    item.updated_at = item.completed_at;
    broadcast("download_completed", item);
  } catch (err) {
    if (controller.signal.aborted) {
      for (const seg of item.segments) {
        if (seg.status === "downloading") {
          seg.status = "paused";
          seg.speed = 0;
        }
      }
      if (item.status !== "cancelled") {
        item.status = "paused";
      }
      item.speed = 0;
      item.eta = null;
      item.updated_at = nowIso();
      broadcast("download_updated", item);
    } else {
      const e = err as Error & { expired?: boolean };
      item.status = e.expired ? "expired_url" : "failed";
      item.error_message = e.message || "Download failed";
      item.speed = 0;
      item.eta = null;
      item.updated_at = nowIso();
      for (const seg of item.segments) {
        if (seg.status === "downloading") {
          seg.status = "failed";
          seg.speed = 0;
        }
      }
      broadcast("download_failed", item);
    }
  } finally {
    activeControllers.delete(id);
    scheduleNextInQueue(item.queue_id);
  }
}

// ---------------------------------------------------------------------------
// Scheduler Loop
// ---------------------------------------------------------------------------

setInterval(() => {
  const now = new Date();
  const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const today = now.toISOString().slice(0, 10);
  const pyWeekday = (now.getDay() + 6) % 7; // 0=Mon..6=Sun

  for (const task of schedules.values()) {
    if (!task.enabled) continue;
    if (task.one_time_date && task.one_time_date !== today) continue;
    if (task.days_of_week.length > 0 && !task.days_of_week.includes(pyWeekday)) continue;

    if (task.start_time === hhmm) {
      const lastMinute = task.last_triggered_at?.slice(0, 16);
      const currentMinute = now.toISOString().slice(0, 16);
      if (lastMinute === currentMinute) continue;

      task.last_triggered_at = nowIso();
      if (task.target_type === "queue") {
        const q = queues.get(task.target_id);
        if (q) {
          q.is_active = true;
          broadcast("queue_updated", q);
          scheduleNextInQueue(q.id);
        }
      } else {
        const dl = downloads.get(task.target_id);
        if (dl && (dl.status === "scheduled" || dl.status === "paused" || dl.status === "queued")) {
          dl.status = "queued";
          broadcast("download_updated", dl);
          scheduleNextInQueue(dl.queue_id);
        }
      }
    }
  }
}, 30_000);

// ---------------------------------------------------------------------------
// Express App & Routes
// ---------------------------------------------------------------------------

async function createServer() {
  const app = express();
  app.use(express.json({ limit: "2mb" }));

  // Health & Stats
  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      service: "hyperdownload-backend",
      ffmpeg_available: false,
      bittorrent_available: false,
    });
  });

  app.get("/api/stats", (_req, res) => {
    const all = Array.from(downloads.values());
    const catMap = new Map<string, { category: string; count: number; bytes: number }>();
    let completed = 0;
    let active = 0;
    let paused = 0;
    let queued = 0;
    let failed = 0;
    let totalBytes = 0;
    let totalSpeed = 0;

    for (const d of all) {
      if (d.status === "completed") completed++;
      else if (d.status === "downloading" || d.status === "probing" || d.status === "assembling") {
        active++;
        totalSpeed += d.speed || 0;
      } else if (d.status === "paused") paused++;
      else if (d.status === "queued" || d.status === "scheduled") queued++;
      else if (d.status === "failed" || d.status === "expired_url") failed++;

      totalBytes += d.downloaded_size || 0;
      const entry = catMap.get(d.category) || { category: d.category, count: 0, bytes: 0 };
      entry.count++;
      entry.bytes += d.downloaded_size || 0;
      catMap.set(d.category, entry);
    }

    res.json({
      ok: true,
      stats: {
        total_count: all.length,
        completed_count: completed,
        active_count: active,
        paused_count: paused,
        queued_count: queued,
        failed_count: failed,
        total_bytes_downloaded: totalBytes,
        current_total_speed: Math.round(totalSpeed * 100) / 100,
        ffmpeg_available: false,
        bittorrent_available: false,
        categories: Array.from(catMap.values()),
      },
    });
  });

  // Downloads
  app.get("/api/downloads", (_req, res) => {
    const list = Array.from(downloads.values()).sort((a, b) =>
      b.created_at.localeCompare(a.created_at)
    );
    res.json({ ok: true, downloads: list });
  });

  app.post("/api/downloads/probe", async (req, res) => {
    try {
      const url = String(req.body?.url || "").trim();
      const headers =
        req.body?.headers && typeof req.body.headers === "object" ? req.body.headers : undefined;
      const probe = await probeUrl(url, headers);
      res.json({ ok: true, probe });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : "Probe failed" });
    }
  });

  app.post("/api/downloads/extract-media", async (req, res) => {
    try {
      const url = String(req.body?.url || "").trim();
      const media = await extractMediaInfo(url);
      res.json({ ok: true, media });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : "Failed to extract media info",
      });
    }
  });

  app.post("/api/downloads/pause-all", (_req, res) => {
    for (const item of downloads.values()) {
      const ctrl = activeControllers.get(item.id);
      if (ctrl) {
        ctrl.abort();
      } else if (item.status === "queued") {
        item.status = "paused";
        item.speed = 0;
        item.eta = null;
        item.updated_at = nowIso();
        broadcast("download_updated", item);
      }
    }
    res.json({ ok: true });
  });

  app.post("/api/downloads/resume-all", (_req, res) => {
    const touchedQueues = new Set<string>();
    for (const item of downloads.values()) {
      if (item.status === "paused") {
        item.status = "queued";
        item.updated_at = nowIso();
        broadcast("download_updated", item);
        touchedQueues.add(item.queue_id);
      }
    }
    for (const qId of touchedQueues) {
      scheduleNextInQueue(qId);
    }
    res.json({ ok: true });
  });

  app.post("/api/downloads/clear-completed", (_req, res) => {
    let cleared = 0;
    for (const [id, item] of downloads.entries()) {
      if (item.status === "completed") {
        downloads.delete(id);
        broadcast("download_deleted", { id });
        cleared++;
      }
    }
    res.json({ ok: true, cleared });
  });

  app.post("/api/downloads", async (req, res) => {
    try {
      const body = req.body || {};
      const url = String(body.url || "").trim();
      if (!url) {
        return res.status(400).json({ ok: false, error: "URL is required" });
      }

      const id = crypto.randomUUID();
      const rawName = body.filename ? String(body.filename) : extractFilenameFromHeaders(url, null);
      const filename = sanitizeFilename(rawName);
      const category =
        body.category && body.category !== "Auto"
          ? String(body.category)
          : detectCategory(filename, null, settings.category_rules);
      const customDir = body.custom_dir ? String(body.custom_dir) : undefined;
      const destination = resolveDestination(filename, category, customDir);
      const queueId = queues.has(String(body.queue_id || "main"))
        ? String(body.queue_id || "main")
        : "main";
      const startImmediately = body.start_immediately !== false;
      const scheduledAt = body.scheduled_at ? String(body.scheduled_at) : null;
      const initialStatus: DownloadStatus = scheduledAt
        ? "scheduled"
        : startImmediately
          ? "queued"
          : "paused";

      const now = nowIso();
      const item: DownloadItem = {
        id,
        url,
        filename,
        category,
        destination,
        total_size: 0,
        downloaded_size: 0,
        progress: 0,
        status: initialStatus,
        speed: 0,
        eta: null,
        connections: Math.max(
          1,
          Math.min(32, Number(body.connections) || settings.max_connections_per_download)
        ),
        supports_range: false,
        etag: null,
        last_modified: null,
        mime_type: null,
        queue_id: queueId,
        queue_order: downloads.size,
        retry_count: 0,
        max_retries: settings.max_retries,
        retry_delay: settings.retry_delay_seconds,
        error_message: null,
        is_media: Boolean(body.is_media),
        format_id: body.format_id ? String(body.format_id) : null,
        headers: body.headers && typeof body.headers === "object" ? body.headers : {},
        checksum_sha256: body.checksum_sha256 ? String(body.checksum_sha256) : null,
        scheduled_at: scheduledAt,
        created_at: now,
        updated_at: now,
        completed_at: null,
        segments: [],
      };

      downloads.set(id, item);
      broadcast("download_added", item);

      if (scheduledAt) {
        const schedId = crypto.randomUUID();
        schedules.set(schedId, {
          id: schedId,
          name: `Auto-start ${filename}`,
          target_type: "download",
          target_id: id,
          start_time: scheduledAt,
          stop_time: null,
          days_of_week: [],
          one_time_date: now.slice(0, 10),
          enabled: true,
          post_action: "none",
          last_triggered_at: null,
          created_at: now,
        });
      } else if (startImmediately) {
        scheduleNextInQueue(queueId);
      }

      return res.status(201).json({ ok: true, download: item });
    } catch (err) {
      return res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : "Failed to create download",
      });
    }
  });

  app.get("/api/downloads/:id", (req, res) => {
    const item = downloads.get(req.params.id);
    if (!item) return res.status(404).json({ ok: false, error: "Download not found" });
    return res.json({ ok: true, download: item });
  });

  app.post("/api/downloads/:id/pause", (req, res) => {
    const item = downloads.get(req.params.id);
    if (!item) return res.status(404).json({ ok: false, error: "Download not found" });
    const ctrl = activeControllers.get(item.id);
    if (ctrl) {
      ctrl.abort();
    } else {
      item.status = "paused";
      item.speed = 0;
      item.eta = null;
      item.updated_at = nowIso();
      broadcast("download_updated", item);
    }
    return res.json({ ok: true, download: item });
  });

  app.post("/api/downloads/:id/resume", (req, res) => {
    const item = downloads.get(req.params.id);
    if (!item) return res.status(404).json({ ok: false, error: "Download not found" });
    if (item.status !== "downloading" && item.status !== "completed") {
      item.status = "queued";
      item.error_message = null;
      item.updated_at = nowIso();
      broadcast("download_updated", item);
      scheduleNextInQueue(item.queue_id);
    }
    return res.json({ ok: true, download: item });
  });

  app.post("/api/downloads/:id/retry", (req, res) => {
    const item = downloads.get(req.params.id);
    if (!item) return res.status(404).json({ ok: false, error: "Download not found" });
    const ctrl = activeControllers.get(item.id);
    if (ctrl) ctrl.abort();
    item.retry_count += 1;
    item.error_message = null;
    item.segments = [];
    item.downloaded_size = 0;
    item.progress = 0;
    item.status = "queued";
    item.updated_at = nowIso();
    broadcast("download_updated", item);
    scheduleNextInQueue(item.queue_id);
    return res.json({ ok: true, download: item });
  });

  app.post("/api/downloads/:id/refresh-url", (req, res) => {
    const item = downloads.get(req.params.id);
    if (!item) return res.status(404).json({ ok: false, error: "Download not found" });
    const newUrl = String(req.body?.url || "").trim();
    if (!newUrl) return res.status(400).json({ ok: false, error: "New URL is required" });
    item.url = newUrl;
    if (req.body?.headers && typeof req.body.headers === "object") {
      item.headers = { ...item.headers, ...req.body.headers };
    }
    item.error_message = null;
    item.status = "queued";
    item.updated_at = nowIso();
    broadcast("download_updated", item);
    scheduleNextInQueue(item.queue_id);
    return res.json({ ok: true, download: item });
  });

  app.delete("/api/downloads/:id", async (req, res) => {
    const id = req.params.id;
    const item = downloads.get(id);
    if (!item) return res.json({ ok: true, deleted: false });

    const ctrl = activeControllers.get(id);
    if (ctrl) {
      item.status = "cancelled";
      ctrl.abort();
    }

    const deleteFile = String(req.query.delete_file || "false").toLowerCase() === "true";
    for (const seg of item.segments) {
      await fsp.unlink(seg.temp_path).catch(() => {});
    }
    if (deleteFile && item.destination) {
      await fsp.unlink(item.destination).catch(() => {});
    }

    downloads.delete(id);
    broadcast("download_deleted", { id });
    return res.json({ ok: true, deleted: true });
  });

  // Queues
  app.get("/api/queues", (_req, res) => {
    res.json({ ok: true, queues: Array.from(queues.values()) });
  });

  app.post("/api/queues", (req, res) => {
    const body = req.body || {};
    const id = crypto.randomUUID().slice(0, 8);
    const queue: QueueConfig = {
      id,
      name: String(body.name || "New Queue"),
      max_concurrent: Math.max(1, Number(body.max_concurrent) || 3),
      is_active: body.is_active !== false,
      auto_start: body.auto_start !== false,
      speed_limit_kbps: Math.max(0, Number(body.speed_limit_kbps) || 0),
      created_at: nowIso(),
    };
    queues.set(id, queue);
    broadcast("queue_updated", queue);
    res.status(201).json({ ok: true, queue });
  });

  app.patch("/api/queues/:id", (req, res) => {
    const queue = queues.get(req.params.id);
    if (!queue) return res.status(404).json({ ok: false, error: "Queue not found" });
    const body = req.body || {};
    if (body.name !== undefined) queue.name = String(body.name);
    if (body.max_concurrent !== undefined) queue.max_concurrent = Math.max(1, Number(body.max_concurrent) || 1);
    if (body.is_active !== undefined) queue.is_active = Boolean(body.is_active);
    if (body.auto_start !== undefined) queue.auto_start = Boolean(body.auto_start);
    if (body.speed_limit_kbps !== undefined) queue.speed_limit_kbps = Math.max(0, Number(body.speed_limit_kbps) || 0);
    broadcast("queue_updated", queue);
    if (queue.is_active) scheduleNextInQueue(queue.id);
    return res.json({ ok: true, queue });
  });

  app.delete("/api/queues/:id", (req, res) => {
    const id = req.params.id;
    if (id === "main") {
      return res.status(400).json({ ok: false, error: "Cannot delete the default Main Queue" });
    }
    const deleted = queues.delete(id);
    for (const d of downloads.values()) {
      if (d.queue_id === id) d.queue_id = "main";
    }
    return res.json({ ok: true, deleted });
  });

  app.post("/api/queues/:id/start", (req, res) => {
    const queue = queues.get(req.params.id);
    if (!queue) return res.status(404).json({ ok: false, error: "Queue not found" });
    queue.is_active = true;
    for (const d of downloads.values()) {
      if (d.queue_id === queue.id && d.status === "paused") {
        d.status = "queued";
        broadcast("download_updated", d);
      }
    }
    broadcast("queue_updated", queue);
    scheduleNextInQueue(queue.id);
    return res.json({ ok: true, queue });
  });

  app.post("/api/queues/:id/stop", (req, res) => {
    const queue = queues.get(req.params.id);
    if (!queue) return res.status(404).json({ ok: false, error: "Queue not found" });
    queue.is_active = false;
    for (const d of downloads.values()) {
      if (d.queue_id === queue.id) {
        const ctrl = activeControllers.get(d.id);
        if (ctrl) ctrl.abort();
        else if (d.status === "queued") {
          d.status = "paused";
          broadcast("download_updated", d);
        }
      }
    }
    broadcast("queue_updated", queue);
    return res.json({ ok: true, queue });
  });

  app.post("/api/queues/:id/reorder", (req, res) => {
    const qId = req.params.id;
    const orderedIds: string[] = Array.isArray(req.body?.download_ids) ? req.body.download_ids : [];
    orderedIds.forEach((dlId, index) => {
      const item = downloads.get(dlId);
      if (item && item.queue_id === qId) {
        item.queue_order = index;
      }
    });
    const list = Array.from(downloads.values())
      .filter((d) => d.queue_id === qId)
      .sort((a, b) => a.queue_order - b.queue_order);
    return res.json({ ok: true, downloads: list });
  });

  // Schedules
  app.get("/api/schedules", (_req, res) => {
    res.json({ ok: true, schedules: Array.from(schedules.values()) });
  });

  app.post("/api/schedules", (req, res) => {
    const body = req.body || {};
    const id = crypto.randomUUID().slice(0, 8);
    const task: ScheduleTask = {
      id,
      name: String(body.name || "Scheduled Task"),
      target_type: body.target_type === "download" ? "download" : "queue",
      target_id: String(body.target_id || "main"),
      start_time: String(body.start_time || "00:00"),
      stop_time: body.stop_time ? String(body.stop_time) : null,
      days_of_week: Array.isArray(body.days_of_week) ? body.days_of_week.map(Number) : [],
      one_time_date: body.one_time_date ? String(body.one_time_date) : null,
      enabled: body.enabled !== false,
      post_action:
        body.post_action === "pause_all" || body.post_action === "exit_app"
          ? body.post_action
          : "none",
      last_triggered_at: null,
      created_at: nowIso(),
    };
    schedules.set(id, task);
    res.status(201).json({ ok: true, schedule: task });
  });

  app.patch("/api/schedules/:id", (req, res) => {
    const task = schedules.get(req.params.id);
    if (!task) return res.status(404).json({ ok: false, error: "Schedule not found" });
    Object.assign(task, req.body || {}, { id: task.id });
    return res.json({ ok: true, schedule: task });
  });

  app.delete("/api/schedules/:id", (req, res) => {
    const deleted = schedules.delete(req.params.id);
    return res.json({ ok: true, deleted });
  });

  // Settings
  app.get("/api/settings", (_req, res) => {
    res.json({ ok: true, settings });
  });

  app.patch("/api/settings", (req, res) => {
    settings = {
      ...settings,
      ...(req.body || {}),
    };
    res.json({ ok: true, settings });
  });

  // Browser Integration
  app.get("/api/browser/status", (_req, res) => {
    res.json({ ok: true, browser: browserStatus });
  });

  app.post("/api/browser/register", (_req, res) => {
    browserStatus.registered = {
      chrome: true,
      edge: true,
      brave: true,
      firefox: true,
    };
    res.json({ ok: true, browser: browserStatus });
  });

  app.get("/api/browser/config", (_req, res) => {
    res.json({
      ok: true,
      config: {
        browser_integration_enabled: settings.browser_integration_enabled,
        show_floating_video_panel: settings.show_floating_video_panel,
        excluded_domains: settings.excluded_domains,
      },
    });
  });

  app.post("/api/browser/config", (req, res) => {
    const body = req.body || {};
    if (body.browser_integration_enabled !== undefined) {
      settings.browser_integration_enabled = Boolean(body.browser_integration_enabled);
    }
    if (body.show_floating_video_panel !== undefined) {
      settings.show_floating_video_panel = Boolean(body.show_floating_video_panel);
    }
    if (Array.isArray(body.excluded_domains)) {
      settings.excluded_domains = body.excluded_domains.map(String);
    }
    res.json({
      ok: true,
      config: {
        browser_integration_enabled: settings.browser_integration_enabled,
        show_floating_video_panel: settings.show_floating_video_panel,
        excluded_domains: settings.excluded_domains,
      },
    });
  });

  app.post("/api/browser/extract-media", async (req, res) => {
    try {
      const url = String(req.body?.url || "").trim();
      const media_info = await extractMediaInfo(url);
      res.json({ ok: true, media_info });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : "Failed" });
    }
  });

  app.post("/api/browser/intercept", async (req, res) => {
    if (!settings.browser_integration_enabled) {
      return res.status(403).json({
        ok: false,
        error: "Browser integration is disabled in settings.",
      });
    }
    const body = req.body || {};
    const url = String(body.url || "").trim();
    const headers: Record<string, string> = {};
    if (body.referrer) headers.Referer = String(body.referrer);
    if (body.user_agent) headers["User-Agent"] = String(body.user_agent);
    if (body.cookies) headers.Cookie = String(body.cookies);

    if (settings.confirm_browser_downloads && body.prompt_user && !body.is_media && wsClients.size > 0) {
      broadcast("browser_download_prompt", {
        url,
        filename: body.filename || "",
        category: body.category || "Auto",
        is_media: false,
        format_id: body.format_id || null,
        headers,
      });
      return res.json({ ok: true, prompted: true });
    }

    const id = crypto.randomUUID();
    const filename = sanitizeFilename(body.filename || extractFilenameFromHeaders(url, null));
    const category = body.category || detectCategory(filename, null, settings.category_rules);
    const now = nowIso();
    const item: DownloadItem = {
      id,
      url,
      filename,
      category,
      destination: resolveDestination(filename, category),
      total_size: 0,
      downloaded_size: 0,
      progress: 0,
      status: "queued",
      speed: 0,
      eta: null,
      connections: settings.max_connections_per_download,
      supports_range: false,
      etag: null,
      last_modified: null,
      mime_type: null,
      queue_id: "main",
      queue_order: downloads.size,
      retry_count: 0,
      max_retries: settings.max_retries,
      retry_delay: settings.retry_delay_seconds,
      error_message: null,
      is_media: Boolean(body.is_media),
      format_id: body.format_id || null,
      headers,
      checksum_sha256: null,
      scheduled_at: null,
      created_at: now,
      updated_at: now,
      completed_at: null,
      segments: [],
    };
    downloads.set(id, item);
    broadcast("download_added", item);
    scheduleNextInQueue("main");
    return res.json({ ok: true, download: item });
  });

  // Frontend Serving: Vite middleware in dev, dist/ static in prod
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  wss.on("connection", (ws) => {
    wsClients.add(ws);
    ws.on("close", () => {
      wsClients.delete(ws);
    });
    ws.on("error", () => {
      wsClients.delete(ws);
    });
  });

  httpServer.on("upgrade", (req, socket, head) => {
    const reqPath = (req.url || "").split("?")[0];
    if (reqPath === "/ws") {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req);
      });
    } else {
      socket.destroy();
    }
  });

  httpServer.listen(PORT, HOST, () => {
    console.log(`HyperDownload Manager listening on http://${HOST}:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error("Failed to start HyperDownload Manager server:", err);
  process.exit(1);
});
