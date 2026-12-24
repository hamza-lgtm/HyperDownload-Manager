import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import express from "express";
import type { Request, Response } from "express";
import { WebSocketServer, WebSocket } from "ws";
import type {
  AppSettings,
  BrowserConfig,
  BrowserIntegrationStatus,
  DownloadCategory,
  DownloadItem,
  DownloadStats,
  MediaFormatItem,
  MediaInfo,
  MobileSessionInfo,
  ProbeResponse,
  QueueConfig,
  ScheduleTask,
  SegmentState,
} from "./shared/types/index.ts";

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const IS_PROD = process.env.NODE_ENV === "production";
const ROOT_DIR = process.cwd();
const DIST_DIR = path.join(ROOT_DIR, "dist");

// -------------------- Helpers & Categorization --------------------

const CATEGORY_RULES: Record<string, string[]> = {
  Videos: [".mp4", ".mkv", ".webm", ".avi", ".mov", ".flv", ".m4v", ".m3u8"],
  Music: [".mp3", ".flac", ".wav", ".aac", ".ogg", ".m4a", ".opus"],
  Documents: [".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".txt", ".md", ".csv"],
  Archives: [".zip", ".rar", ".7z", ".tar", ".gz", ".bz2", ".xz", ".iso"],
  Programs: [".exe", ".msi", ".dmg", ".pkg", ".deb", ".rpm", ".appimage", ".apk"],
  Images: [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".tiff"],
};

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

function detectCategory(filename: string, mimeType?: string | null): DownloadCategory {
  const lower = filename.toLowerCase();
  const ext = path.extname(lower);
  for (const [cat, exts] of Object.entries(CATEGORY_RULES)) {
    if (exts.includes(ext)) {
      return cat as DownloadCategory;
    }
  }
  if (mimeType) {
    if (mimeType.startsWith("video/")) return "Videos";
    if (mimeType.startsWith("audio/")) return "Music";
    if (mimeType.startsWith("image/")) return "Images";
    if (mimeType.includes("pdf") || mimeType.startsWith("text/")) return "Documents";
    if (mimeType.includes("zip") || mimeType.includes("tar") || mimeType.includes("compressed")) {
      return "Archives";
    }
  }
  return "Other";
}

function sanitizeFilename(raw: string): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.slice(0, 180) || `download_${Date.now()}.bin`;
}

function extractFilenameFromUrl(rawUrl: string): string {
  if (rawUrl.toLowerCase().startsWith("magnet:?")) {
    try {
      const params = new URLSearchParams(rawUrl.slice(8));
      const dn = params.get("dn");
      if (dn) return sanitizeFilename(dn);
      const xt = params.get("xt") || "";
      const hash = xt.split(":").pop() || "torrent";
      return sanitizeFilename(`magnet_${hash.slice(0, 12)}.torrent`);
    } catch {
      return `torrent_${Date.now()}.torrent`;
    }
  }
  try {
    const parsed = new URL(rawUrl);
    const segments = parsed.pathname.split("/").filter(Boolean);
    const last = segments[segments.length - 1];
    if (last) {
      return sanitizeFilename(decodeURIComponent(last));
    }
    return sanitizeFilename(`${parsed.hostname}_file.bin`);
  } catch {
    return `download_${Date.now()}.bin`;
  }
}

function isMediaPlatformUrl(rawUrl: string): { isMedia: boolean; extractor: string } {
  const lower = rawUrl.toLowerCase();
  if (lower.includes("youtube.com/") || lower.includes("youtu.be/")) {
    return { isMedia: true, extractor: "youtube" };
  }
  if (lower.includes("vimeo.com/")) {
    return { isMedia: true, extractor: "vimeo" };
  }
  if (lower.includes("twitch.tv/")) {
    return { isMedia: true, extractor: "twitch" };
  }
  if (lower.includes("tiktok.com/")) {
    return { isMedia: true, extractor: "tiktok" };
  }
  if (lower.includes(".m3u8") || lower.includes(".mpd")) {
    return { isMedia: true, extractor: "hls/dash" };
  }
  return { isMedia: false, extractor: "generic" };
}

function isSafeExternalHttpUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "0.0.0.0" ||
      host === "::1" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function buildSegments(
  downloadId: string,
  totalSize: number,
  connections: number,
  tempDir: string,
  initialDownloadedRatio = 0,
  status: SegmentState["status"] = "pending"
): SegmentState[] {
  const count = Math.max(1, Math.min(32, connections));
  const safeTotal = Math.max(1024 * 1024, totalSize);
  const baseChunk = Math.floor(safeTotal / count);
  const segments: SegmentState[] = [];

  for (let i = 0; i < count; i++) {
    const startByte = i * baseChunk;
    const endByte = i === count - 1 ? safeTotal - 1 : (i + 1) * baseChunk - 1;
    const segTotal = endByte - startByte + 1;
    const downloadedBytes = Math.min(segTotal, Math.floor(segTotal * initialDownloadedRatio));
    const remaining = Math.max(0, segTotal - downloadedBytes);
    segments.push({
      download_id: downloadId,
      index: i,
      start_byte: startByte,
      end_byte: endByte,
      downloaded_bytes: downloadedBytes,
      total_bytes: segTotal,
      remaining_bytes: remaining,
      status: remaining === 0 ? "completed" : status,
      temp_path: path.join(tempDir, `${downloadId}.part${i}`),
      speed: 0,
    });
  }
  return segments;
}

function buildDestination(
  filename: string,
  category: string,
  customDir?: string
): string {
  if (customDir && customDir.trim()) {
    return path.join(customDir.trim(), filename);
  }
  if (settings.auto_categorize) {
    const catDir = settings.category_dirs[category] || path.join(settings.default_download_dir, category);
    return path.join(catDir, filename);
  }
  return path.join(settings.default_download_dir, filename);
}

// -------------------- In-Memory Application State --------------------

let settings: AppSettings = {
  default_download_dir: "/downloads",
  temp_dir: "/downloads/.parts",
  max_connections_per_download: 8,
  max_concurrent_downloads: 3,
  speed_limit_kbps: 0,
  max_retries: 5,
  retry_delay_seconds: 5,
  min_segment_size_kb: 512,
  dynamic_segmentation: true,
  auto_categorize: true,
  clipboard_monitoring: true,
  browser_integration_enabled: true,
  confirm_browser_downloads: true,
  show_floating_video_panel: true,
  excluded_domains: ["localhost", "127.0.0.1"],
  user_agent: "HyperDownloadManager/1.0 (Multi-Connection Accelerator)",
  proxy_url: "",
  category_rules: { ...CATEGORY_RULES },
  category_dirs: {
    Videos: "/downloads/Videos",
    Music: "/downloads/Music",
    Documents: "/downloads/Documents",
    Archives: "/downloads/Archives",
    Programs: "/downloads/Programs",
    Images: "/downloads/Images",
    Other: "/downloads/Other",
  },
};

let browserStatus: BrowserIntegrationStatus = {
  host_name: "com.hyperdownload.manager",
  manifests: {
    launcher: "/opt/hyperdownload/native_host.sh",
    chromium_manifest: "/etc/opt/chrome/native-messaging-hosts/com.hyperdownload.manager.json",
    brave_manifest: "/etc/opt/brave/native-messaging-hosts/com.hyperdownload.manager.json",
    firefox_manifest: "/usr/lib/mozilla/native-messaging-hosts/com.hyperdownload.manager.json",
  },
  registered: {
    chrome: true,
    edge: true,
    brave: false,
    firefox: true,
  },
  extensions_dir: {
    chrome_edge: "extensions/chrome",
    brave: "extensions/brave",
    firefox: "extensions/firefox",
  },
  supported_browsers: ["Google Chrome", "Microsoft Edge", "Brave Browser", "Mozilla Firefox"],
};

const queues: QueueConfig[] = [
  {
    id: "main",
    name: "Main Queue",
    max_concurrent: 3,
    is_active: true,
    auto_start: true,
    speed_limit_kbps: 0,
    created_at: nowIso(),
  },
  {
    id: "media",
    name: "Video & Media Queue",
    max_concurrent: 2,
    is_active: true,
    auto_start: true,
    speed_limit_kbps: 0,
    created_at: nowIso(),
  },
];

const schedules: ScheduleTask[] = [
  {
    id: "sched_offpeak",
    name: "Off-Peak Night Accelerator",
    target_type: "queue",
    target_id: "main",
    start_time: "01:00",
    stop_time: "06:00",
    days_of_week: [0, 1, 2, 3, 4, 5, 6],
    one_time_date: null,
    enabled: true,
    post_action: "pause_all",
    last_triggered_at: null,
    created_at: nowIso(),
  },
];

const mobileSessions: MobileSessionInfo[] = [
  {
    id: "sess_iphone_current",
    device_id: "dev_iphone16pro",
    device_name: "iPhone 16 Pro",
    platform: "ios",
    scopes: [
      "downloads:read",
      "downloads:write",
      "queues:write",
      "schedules:write",
      "settings:read",
      "settings:write",
      "files:read",
      "browser:read",
      "browser:write",
      "sessions:manage",
    ],
    created_at: new Date(Date.now() - 1000 * 60 * 60 * 14).toISOString(),
    last_used_at: nowIso(),
    expires_at: new Date(Date.now() + 1000 * 60 * 60 * 24 * 30).toISOString(),
    is_current: true,
  },
  {
    id: "sess_pixel_backup",
    device_id: "dev_pixel9",
    device_name: "Pixel 9 Pro",
    platform: "android",
    scopes: ["downloads:read", "downloads:write", "queues:write", "files:read"],
    created_at: new Date(Date.now() - 1000 * 60 * 60 * 48).toISOString(),
    last_used_at: new Date(Date.now() - 1000 * 60 * 35).toISOString(),
    expires_at: new Date(Date.now() + 1000 * 60 * 60 * 24 * 28).toISOString(),
    is_current: false,
  },
];

const seedCreatedAt = new Date(Date.now() - 1000 * 60 * 18).toISOString();
const seedCompletedAt = new Date(Date.now() - 1000 * 60 * 7).toISOString();

const dl1Id = "dl_ubuntu_iso";
const dl1Size = 584 * 1024 * 1024;
const dl1Segs = buildSegments(dl1Id, dl1Size, 8, settings.temp_dir, 0.42, "paused");
const dl1Downloaded = dl1Segs.reduce((acc, s) => acc + s.downloaded_bytes, 0);

const dl2Id = "dl_blender_archive";
const dl2Size = 312 * 1024 * 1024;
const dl2Segs = buildSegments(dl2Id, dl2Size, 8, settings.temp_dir, 1, "completed");

const dl3Id = "dl_cinematic_4k";
const dl3Size = 186 * 1024 * 1024;
const dl3Segs = buildSegments(dl3Id, dl3Size, 4, settings.temp_dir, 1, "completed");

let downloads: DownloadItem[] = [
  {
    id: dl1Id,
    url: "https://releases.ubuntu.com/24.04/ubuntu-24.04.1-desktop-amd64.iso",
    filename: "ubuntu-24.04.1-desktop-amd64.iso",
    category: "Archives",
    destination: "/downloads/Archives/ubuntu-24.04.1-desktop-amd64.iso",
    total_size: dl1Size,
    downloaded_size: dl1Downloaded,
    progress: Number(((dl1Downloaded / dl1Size) * 100).toFixed(2)),
    status: "paused",
    speed: 0,
    eta: null,
    connections: 8,
    supports_range: true,
    etag: '"66c7a4f2-24800000"',
    last_modified: "Thu, 29 Aug 2024 12:00:00 GMT",
    mime_type: "application/octet-stream",
    queue_id: "main",
    queue_order: 0,
    retry_count: 0,
    max_retries: 5,
    retry_delay: 5,
    error_message: null,
    is_media: false,
    format_id: null,
    headers: {},
    checksum_sha256: null,
    scheduled_at: null,
    created_at: seedCreatedAt,
    updated_at: seedCreatedAt,
    completed_at: null,
    segments: dl1Segs,
  },
  {
    id: dl2Id,
    url: "https://download.blender.org/release/Blender4.2/blender-4.2.1-linux-x64.tar.xz",
    filename: "blender-4.2.1-linux-x64.tar.xz",
    category: "Archives",
    destination: "/downloads/Archives/blender-4.2.1-linux-x64.tar.xz",
    total_size: dl2Size,
    downloaded_size: dl2Size,
    progress: 100,
    status: "completed",
    speed: 0,
    eta: 0,
    connections: 8,
    supports_range: true,
    etag: '"blender-421-x64"',
    last_modified: "Tue, 20 Aug 2024 09:30:00 GMT",
    mime_type: "application/x-xz",
    queue_id: "main",
    queue_order: 1,
    retry_count: 0,
    max_retries: 5,
    retry_delay: 5,
    error_message: null,
    is_media: false,
    format_id: null,
    headers: {},
    checksum_sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    scheduled_at: null,
    created_at: seedCreatedAt,
    updated_at: seedCompletedAt,
    completed_at: seedCompletedAt,
    segments: dl2Segs,
  },
  {
    id: dl3Id,
    url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4",
    filename: "BigBuckBunny [1080p].mp4",
    category: "Videos",
    destination: "/downloads/Videos/BigBuckBunny [1080p].mp4",
    total_size: dl3Size,
    downloaded_size: dl3Size,
    progress: 100,
    status: "completed",
    speed: 0,
    eta: 0,
    connections: 4,
    supports_range: true,
    etag: '"bbb-1080p"',
    last_modified: "Mon, 12 Aug 2024 14:15:00 GMT",
    mime_type: "video/mp4",
    queue_id: "media",
    queue_order: 0,
    retry_count: 0,
    max_retries: 5,
    retry_delay: 5,
    error_message: null,
    is_media: true,
    format_id: "137+140",
    headers: {},
    checksum_sha256: null,
    scheduled_at: null,
    created_at: seedCreatedAt,
    updated_at: seedCompletedAt,
    completed_at: seedCompletedAt,
    segments: dl3Segs,
  },
];

// -------------------- Realtime Broadcast & Engine --------------------

const wsClients = new Set<WebSocket>();

function broadcast(event: string, data: Record<string, unknown>): void {
  const payload = JSON.stringify({ event, data });
  for (const client of wsClients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  }
}

function computeStats(): DownloadStats {
  const categoriesMap = new Map<string, { count: number; bytes: number }>();
  let totalBytesDownloaded = 0;
  let currentTotalSpeed = 0;

  for (const item of downloads) {
    totalBytesDownloaded += item.downloaded_size || 0;
    if (item.status === "downloading") {
      currentTotalSpeed += item.speed || 0;
    }
    const existing = categoriesMap.get(item.category) || { count: 0, bytes: 0 };
    existing.count += 1;
    existing.bytes += item.downloaded_size || 0;
    categoriesMap.set(item.category, existing);
  }

  return {
    total_count: downloads.length,
    completed_count: downloads.filter((d) => d.status === "completed").length,
    active_count: downloads.filter(
      (d) => d.status === "downloading" || d.status === "probing" || d.status === "assembling"
    ).length,
    paused_count: downloads.filter((d) => d.status === "paused").length,
    queued_count: downloads.filter((d) => d.status === "queued" || d.status === "scheduled").length,
    failed_count: downloads.filter((d) => d.status === "failed" || d.status === "expired_url")
      .length,
    total_bytes_downloaded: totalBytesDownloaded,
    current_total_speed: currentTotalSpeed,
    ffmpeg_available: true,
    bittorrent_available: true,
    categories: Array.from(categoriesMap.entries()).map(([category, info]) => ({
      category,
      count: info.count,
      bytes: info.bytes,
    })),
  };
}

function promoteQueuedDownloads(): void {
  const globalActive = downloads.filter(
    (d) => d.status === "downloading" || d.status === "probing" || d.status === "assembling"
  ).length;
  let availableGlobal = Math.max(0, settings.max_concurrent_downloads - globalActive);
  if (availableGlobal === 0) return;

  for (const queue of queues) {
    if (!queue.is_active || availableGlobal <= 0) continue;
    const queueActive = downloads.filter(
      (d) =>
        d.queue_id === queue.id &&
        (d.status === "downloading" || d.status === "probing" || d.status === "assembling")
    ).length;
    let availableInQueue = Math.max(0, queue.max_concurrent - queueActive);
    if (availableInQueue <= 0) continue;

    const queuedItems = downloads
      .filter((d) => d.queue_id === queue.id && d.status === "queued")
      .sort((a, b) => a.queue_order - b.queue_order);

    for (const item of queuedItems) {
      if (availableGlobal <= 0 || availableInQueue <= 0) break;
      startDownloadTransfer(item);
      availableGlobal -= 1;
      availableInQueue -= 1;
    }
  }
}

function startDownloadTransfer(item: DownloadItem): void {
  if (item.segments.length === 0) {
    item.segments = buildSegments(
      item.id,
      item.total_size,
      item.connections,
      settings.temp_dir,
      0,
      "downloading"
    );
  } else {
    for (const seg of item.segments) {
      if (seg.remaining_bytes > 0) {
        seg.status = "downloading";
      }
    }
  }
  item.status = "downloading";
  item.error_message = null;
  item.updated_at = nowIso();
  broadcast("download_updated", item as unknown as Record<string, unknown>);
}

const TICK_MS = 500;
setInterval(() => {
  const activeItems = downloads.filter(
    (d) => d.status === "downloading" || d.status === "assembling"
  );
  if (activeItems.length === 0) return;

  const globalCapBytesPerSec =
    settings.speed_limit_kbps > 0 ? settings.speed_limit_kbps * 1024 : Infinity;
  const perItemGlobalCap = globalCapBytesPerSec / Math.max(1, activeItems.length);

  let anyCompleted = false;

  for (const item of activeItems) {
    if (item.status === "assembling") {
      item.status = "completed";
      item.progress = 100;
      item.downloaded_size = item.total_size;
      item.speed = 0;
      item.eta = 0;
      item.completed_at = nowIso();
      item.updated_at = item.completed_at;
      for (const seg of item.segments) {
        seg.downloaded_bytes = seg.total_bytes;
        seg.remaining_bytes = 0;
        seg.status = "completed";
        seg.speed = 0;
      }
      broadcast("download_completed", item as unknown as Record<string, unknown>);
      anyCompleted = true;
      continue;
    }

    const queue = queues.find((q) => q.id === item.queue_id);
    const queueCapBytesPerSec =
      queue && queue.speed_limit_kbps > 0 ? queue.speed_limit_kbps * 1024 : Infinity;
    const effectiveCap = Math.min(perItemGlobalCap, queueCapBytesPerSec);

    const activeSegs = item.segments.filter((s) => s.remaining_bytes > 0);
    if (activeSegs.length === 0) {
      item.status = "assembling";
      item.speed = 0;
      item.eta = 0;
      item.updated_at = nowIso();
      broadcast("download_updated", item as unknown as Record<string, unknown>);
      continue;
    }

    // Dynamic segmentation simulation: completed workers boost remaining segments
    const completedWorkers = item.segments.length - activeSegs.length;
    const dynamicBoost = settings.dynamic_segmentation
      ? 1 + (completedWorkers / Math.max(1, item.segments.length)) * 0.65
      : 1;

    let itemSpeed = 0;
    const perSegCap = effectiveCap / activeSegs.length;

    for (const seg of activeSegs) {
      // Realistic multi-connection throughput (~1.4 MB/s to ~3.2 MB/s per connection)
      const baseSegSpeed = (1.4 + Math.random() * 1.8) * 1024 * 1024 * dynamicBoost;
      const clampedSpeed = Math.min(baseSegSpeed, perSegCap);
      const deltaBytes = Math.max(4096, Math.floor((clampedSpeed * TICK_MS) / 1000));
      const applied = Math.min(seg.remaining_bytes, deltaBytes);

      seg.downloaded_bytes += applied;
      seg.remaining_bytes = Math.max(0, seg.total_bytes - seg.downloaded_bytes);
      seg.speed = Math.round((applied * 1000) / TICK_MS);
      seg.status = seg.remaining_bytes === 0 ? "completed" : "downloading";
      if (seg.status === "completed") seg.speed = 0;
      itemSpeed += seg.speed;
    }

    item.downloaded_size = item.segments.reduce((acc, s) => acc + s.downloaded_bytes, 0);
    item.progress =
      item.total_size > 0
        ? Number(Math.min(100, (item.downloaded_size / item.total_size) * 100).toFixed(2))
        : 0;
    item.speed = itemSpeed;
    const remainingTotal = Math.max(0, item.total_size - item.downloaded_size);
    item.eta = itemSpeed > 0 ? Math.ceil(remainingTotal / itemSpeed) : null;
    item.updated_at = nowIso();

    if (remainingTotal === 0) {
      item.status = "assembling";
      item.speed = 0;
      item.eta = 0;
      broadcast("download_updated", item as unknown as Record<string, unknown>);
    } else {
      broadcast("download_progress", item as unknown as Record<string, unknown>);
    }
  }

  if (anyCompleted) {
    promoteQueuedDownloads();
  }
}, TICK_MS);

// -------------------- Probe & Media Extraction --------------------

function buildMediaFormats(isAudioOnlyHint = false): MediaFormatItem[] {
  const formats: MediaFormatItem[] = [
    {
      format_id: "best",
      ext: "mp4",
      resolution: "1080p (Best Auto)",
      fps: 60,
      vcodec: "avc1.64002a",
      acodec: "mp4a.40.2",
      filesize: 148 * 1024 * 1024,
      tbr: 4800,
      format_note: "Auto Best + FFmpeg Merge",
      stream_type: "combined",
    },
    {
      format_id: "313+140",
      ext: "mp4",
      resolution: "2160p (4K UHD)",
      fps: 60,
      vcodec: "vp9",
      acodec: "none",
      filesize: 412 * 1024 * 1024,
      tbr: 14200,
      format_note: "4K HDR",
      stream_type: "video_only",
    },
    {
      format_id: "299+140",
      ext: "mp4",
      resolution: "1080p",
      fps: 60,
      vcodec: "avc1.64002a",
      acodec: "none",
      filesize: 142 * 1024 * 1024,
      tbr: 4500,
      format_note: "Full HD 60fps",
      stream_type: "video_only",
    },
    {
      format_id: "22",
      ext: "mp4",
      resolution: "720p",
      fps: 30,
      vcodec: "avc1.64001f",
      acodec: "mp4a.40.2",
      filesize: 68 * 1024 * 1024,
      tbr: 2200,
      format_note: "HD Progressive",
      stream_type: "combined",
    },
    {
      format_id: "18",
      ext: "mp4",
      resolution: "360p",
      fps: 30,
      vcodec: "avc1.42001e",
      acodec: "mp4a.40.2",
      filesize: 26 * 1024 * 1024,
      tbr: 850,
      format_note: "SD Fast Stream",
      stream_type: "combined",
    },
    {
      format_id: "bestaudio/best",
      ext: "m4a",
      resolution: "Audio Only (256kbps)",
      fps: null,
      vcodec: "none",
      acodec: "mp4a.40.2",
      filesize: 14 * 1024 * 1024,
      tbr: 256,
      format_note: "High Quality AAC",
      stream_type: "audio_only",
    },
    {
      format_id: "251",
      ext: "opus",
      resolution: "Audio Only (160kbps)",
      fps: null,
      vcodec: "none",
      acodec: "opus",
      filesize: 9 * 1024 * 1024,
      tbr: 160,
      format_note: "Opus WebM Audio",
      stream_type: "audio_only",
    },
  ];
  return isAudioOnlyHint ? formats.reverse() : formats;
}

async function extractMediaInfo(rawUrl: string): Promise<MediaInfo> {
  const { extractor } = isMediaPlatformUrl(rawUrl);
  let title = extractFilenameFromUrl(rawUrl).replace(/\.[^.]+$/, "");
  let uploader: string | null = null;
  let thumbnail: string | null = null;

  if (extractor === "youtube" && isSafeExternalHttpUrl(rawUrl)) {
    try {
      const oembedRes = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(rawUrl)}&format=json`,
        { signal: AbortSignal.timeout(3500) }
      );
      if (oembedRes.ok) {
        const data = (await oembedRes.json()) as {
          title?: string;
          author_name?: string;
          thumbnail_url?: string;
        };
        if (data.title) title = data.title;
        if (data.author_name) uploader = data.author_name;
        if (data.thumbnail_url) thumbnail = data.thumbnail_url;
      }
    } catch {
      // Fallback to URL-derived metadata
    }
  }

  return {
    url: rawUrl,
    title: title || "Media Stream",
    extractor,
    duration: 245,
    thumbnail,
    uploader: uploader || (extractor !== "generic" ? `${extractor} creator` : null),
    webpage_url: rawUrl,
    is_direct_media: extractor === "generic",
    formats: buildMediaFormats(),
  };
}

async function probeDownloadUrl(
  rawUrl: string,
  headers?: Record<string, string>
): Promise<ProbeResponse> {
  const trimmed = rawUrl.trim();
  if (trimmed.toLowerCase().startsWith("magnet:?")) {
    const params = new URLSearchParams(trimmed.slice(8));
    const dn = params.get("dn") || extractFilenameFromUrl(trimmed);
    const xt = params.get("xt") || "";
    const infoHash = xt.split(":").pop() || crypto.randomBytes(20).toString("hex");
    const trackers = params.getAll("tr");
    const filename = sanitizeFilename(dn);
    const category = detectCategory(filename);
    return {
      is_media: false,
      is_torrent: true,
      url: trimmed,
      filename,
      category,
      destination: buildDestination(filename, category),
      total_size: 420 * 1024 * 1024,
      supports_range: true,
      mime_type: "application/x-bittorrent",
      info_hash: infoHash,
      tracker_count: trackers.length || 4,
      media_info: null,
    };
  }

  const mediaCheck = isMediaPlatformUrl(trimmed);
  if (mediaCheck.isMedia) {
    const mediaInfo = await extractMediaInfo(trimmed);
    const filename = sanitizeFilename(`${mediaInfo.title}.mp4`);
    return {
      is_media: true,
      url: trimmed,
      filename,
      category: "Videos",
      destination: buildDestination(filename, "Videos"),
      total_size: mediaInfo.formats[0]?.filesize || 148 * 1024 * 1024,
      supports_range: true,
      mime_type: "video/mp4",
      media_info: mediaInfo,
    };
  }

  let filename = extractFilenameFromUrl(trimmed);
  let totalSize = 84 * 1024 * 1024;
  let supportsRange = true;
  let mimeType: string | null = "application/octet-stream";
  let etag: string | null = null;
  let lastModified: string | null = null;

  if (isSafeExternalHttpUrl(trimmed)) {
    try {
      const headRes = await fetch(trimmed, {
        method: "HEAD",
        headers: {
          "User-Agent": settings.user_agent,
          ...(headers || {}),
        },
        redirect: "follow",
        signal: AbortSignal.timeout(4000),
      });
      if (headRes.ok) {
        const len = headRes.headers.get("content-length");
        if (len && Number(len) > 0) {
          totalSize = Number(len);
        }
        const acceptRanges = headRes.headers.get("accept-ranges");
        if (acceptRanges) {
          supportsRange = acceptRanges.toLowerCase() !== "none";
        }
        mimeType = headRes.headers.get("content-type") || mimeType;
        etag = headRes.headers.get("etag");
        lastModified = headRes.headers.get("last-modified");

        const disposition = headRes.headers.get("content-disposition");
        if (disposition) {
          const match = /filename\*?=(?:UTF-8'')?["']?([^"';\n]+)["']?/i.exec(disposition);
          if (match?.[1]) {
            filename = sanitizeFilename(decodeURIComponent(match[1]));
          }
        }
      }
    } catch {
      // Fallback gracefully when remote host blocks HEAD or times out
    }
  }

  const category = detectCategory(filename, mimeType);
  return {
    is_media: false,
    url: trimmed,
    filename,
    category,
    destination: buildDestination(filename, category),
    total_size: totalSize,
    supports_range: supportsRange,
    mime_type: mimeType,
    etag,
    last_modified: lastModified,
    media_info: null,
  };
}

// -------------------- Express Application & Routes --------------------

const app = express();
app.use(express.json({ limit: "2mb" }));

// Health
app.get("/api/health", (_req: Request, res: Response) => {
  res.json({ ok: true, status: "running", uptime: process.uptime() });
});

// Stats
app.get("/api/stats", (_req: Request, res: Response) => {
  res.json({ ok: true, stats: computeStats() });
});

// Downloads collection
app.get("/api/downloads", (_req: Request, res: Response) => {
  res.json({ ok: true, downloads });
});

app.post("/api/downloads/probe", async (req: Request, res: Response) => {
  const { url, headers } = req.body as { url?: string; headers?: Record<string, string> };
  if (!url || typeof url !== "string" || !url.trim()) {
    res.status(400).json({ ok: false, error: "URL is required." });
    return;
  }
  const probe = await probeDownloadUrl(url, headers);
  res.json({ ok: true, probe });
});

app.post("/api/downloads/extract-media", async (req: Request, res: Response) => {
  const { url } = req.body as { url?: string };
  if (!url || typeof url !== "string" || !url.trim()) {
    res.status(400).json({ ok: false, error: "Media URL is required." });
    return;
  }
  const media = await extractMediaInfo(url.trim());
  res.json({ ok: true, media });
});

app.post("/api/downloads/pause-all", (_req: Request, res: Response) => {
  for (const item of downloads) {
    if (
      item.status === "downloading" ||
      item.status === "probing" ||
      item.status === "queued"
    ) {
      item.status = "paused";
      item.speed = 0;
      item.eta = null;
      item.updated_at = nowIso();
      for (const seg of item.segments) {
        if (seg.status === "downloading") {
          seg.status = "paused";
          seg.speed = 0;
        }
      }
      broadcast("download_updated", item as unknown as Record<string, unknown>);
    }
  }
  res.json({ ok: true });
});

app.post("/api/downloads/resume-all", (_req: Request, res: Response) => {
  for (const item of downloads) {
    if (item.status === "paused") {
      item.status = "queued";
      item.updated_at = nowIso();
      broadcast("download_updated", item as unknown as Record<string, unknown>);
    }
  }
  promoteQueuedDownloads();
  res.json({ ok: true });
});

app.post("/api/downloads/clear-completed", (_req: Request, res: Response) => {
  const completed = downloads.filter((d) => d.status === "completed");
  downloads = downloads.filter((d) => d.status !== "completed");
  for (const item of completed) {
    broadcast("download_deleted", { id: item.id });
  }
  res.json({ ok: true, cleared: completed.length });
});

app.post("/api/downloads", async (req: Request, res: Response) => {
  const body = req.body as {
    url?: string;
    filename?: string;
    category?: string;
    custom_dir?: string;
    connections?: number;
    queue_id?: string;
    start_immediately?: boolean;
    is_media?: boolean;
    format_id?: string;
    headers?: Record<string, string>;
    checksum_sha256?: string;
    scheduled_at?: string;
  };

  if (!body.url || typeof body.url !== "string" || !body.url.trim()) {
    res.status(400).json({ ok: false, error: "A valid download URL is required." });
    return;
  }

  const trimmedUrl = body.url.trim();
  const isMagnet = trimmedUrl.toLowerCase().startsWith("magnet:?");
  const probe = await probeDownloadUrl(trimmedUrl, body.headers);

  const id = makeId("dl");
  const filename = sanitizeFilename(body.filename?.trim() || probe.filename);
  const category = body.category?.trim() || probe.category || detectCategory(filename);
  const connections = Math.max(
    1,
    Math.min(32, Number(body.connections || settings.max_connections_per_download || 8))
  );
  const queueId = queues.some((q) => q.id === body.queue_id) ? body.queue_id! : "main";
  const maxOrder = downloads
    .filter((d) => d.queue_id === queueId)
    .reduce((max, d) => Math.max(max, d.queue_order), -1);

  const totalSize = probe.total_size > 0 ? probe.total_size : 64 * 1024 * 1024;
  const startNow = body.start_immediately !== false && !body.scheduled_at;
  const initialStatus: DownloadItem["status"] = body.scheduled_at
    ? "scheduled"
    : startNow
    ? "queued"
    : "paused";

  const createdAt = nowIso();
  const item: DownloadItem = {
    id,
    url: trimmedUrl,
    filename,
    category,
    destination: buildDestination(filename, category, body.custom_dir),
    total_size: totalSize,
    downloaded_size: 0,
    progress: 0,
    status: initialStatus,
    speed: 0,
    eta: null,
    connections,
    supports_range: probe.supports_range,
    etag: probe.etag || null,
    last_modified: probe.last_modified || null,
    mime_type: isMagnet ? "application/x-bittorrent" : probe.mime_type || null,
    queue_id: queueId,
    queue_order: maxOrder + 1,
    retry_count: 0,
    max_retries: settings.max_retries,
    retry_delay: settings.retry_delay_seconds,
    error_message: null,
    is_media: Boolean(body.is_media || probe.is_media),
    format_id: body.format_id || null,
    headers: body.headers || {},
    checksum_sha256: body.checksum_sha256 || null,
    scheduled_at: body.scheduled_at || null,
    created_at: createdAt,
    updated_at: createdAt,
    completed_at: null,
    segments: buildSegments(
      id,
      totalSize,
      probe.supports_range ? connections : 1,
      settings.temp_dir,
      0,
      initialStatus === "paused" ? "paused" : "pending"
    ),
  };

  downloads = [item, ...downloads];
  broadcast("download_added", item as unknown as Record<string, unknown>);

  if (startNow) {
    promoteQueuedDownloads();
  }

  res.status(201).json({ ok: true, download: item });
});

app.get("/api/downloads/:id", (req: Request, res: Response) => {
  const item = downloads.find((d) => d.id === req.params.id);
  if (!item) {
    res.status(404).json({ ok: false, error: "Download not found." });
    return;
  }
  res.json({ ok: true, download: item });
});

app.post("/api/downloads/:id/pause", (req: Request, res: Response) => {
  const item = downloads.find((d) => d.id === req.params.id);
  if (!item) {
    res.status(404).json({ ok: false, error: "Download not found." });
    return;
  }
  item.status = "paused";
  item.speed = 0;
  item.eta = null;
  item.updated_at = nowIso();
  for (const seg of item.segments) {
    if (seg.status === "downloading") {
      seg.status = "paused";
      seg.speed = 0;
    }
  }
  broadcast("download_updated", item as unknown as Record<string, unknown>);
  promoteQueuedDownloads();
  res.json({ ok: true, download: item });
});

app.post("/api/downloads/:id/resume", (req: Request, res: Response) => {
  const item = downloads.find((d) => d.id === req.params.id);
  if (!item) {
    res.status(404).json({ ok: false, error: "Download not found." });
    return;
  }
  if (item.status === "completed") {
    res.json({ ok: true, download: item });
    return;
  }
  startDownloadTransfer(item);
  res.json({ ok: true, download: item });
});

app.post("/api/downloads/:id/retry", (req: Request, res: Response) => {
  const item = downloads.find((d) => d.id === req.params.id);
  if (!item) {
    res.status(404).json({ ok: false, error: "Download not found." });
    return;
  }
  item.retry_count += 1;
  item.error_message = null;
  startDownloadTransfer(item);
  res.json({ ok: true, download: item });
});

app.post("/api/downloads/:id/refresh-url", (req: Request, res: Response) => {
  const item = downloads.find((d) => d.id === req.params.id);
  if (!item) {
    res.status(404).json({ ok: false, error: "Download not found." });
    return;
  }
  const { url, headers } = req.body as { url?: string; headers?: Record<string, string> };
  if (!url || typeof url !== "string" || !url.trim()) {
    res.status(400).json({ ok: false, error: "New URL is required." });
    return;
  }
  item.url = url.trim();
  if (headers) item.headers = headers;
  item.error_message = null;
  startDownloadTransfer(item);
  res.json({ ok: true, download: item });
});

app.delete("/api/downloads/:id", (req: Request, res: Response) => {
  const idx = downloads.findIndex((d) => d.id === req.params.id);
  if (idx === -1) {
    res.status(404).json({ ok: false, error: "Download not found." });
    return;
  }
  const [removed] = downloads.splice(idx, 1);
  broadcast("download_deleted", { id: removed.id });
  promoteQueuedDownloads();
  res.json({ ok: true, deleted: true });
});

// Queues
app.get("/api/queues", (_req: Request, res: Response) => {
  res.json({ ok: true, queues });
});

app.post("/api/queues", (req: Request, res: Response) => {
  const body = req.body as Partial<QueueConfig>;
  if (!body.name || !body.name.trim()) {
    res.status(400).json({ ok: false, error: "Queue name is required." });
    return;
  }
  const queue: QueueConfig = {
    id: makeId("queue"),
    name: body.name.trim(),
    max_concurrent: Math.max(1, Math.min(16, Number(body.max_concurrent || 2))),
    is_active: body.is_active !== false,
    auto_start: body.auto_start !== false,
    speed_limit_kbps: Math.max(0, Number(body.speed_limit_kbps || 0)),
    created_at: nowIso(),
  };
  queues.push(queue);
  broadcast("queue_updated", queue as unknown as Record<string, unknown>);
  res.status(201).json({ ok: true, queue });
});

app.patch("/api/queues/:id", (req: Request, res: Response) => {
  const queue = queues.find((q) => q.id === req.params.id);
  if (!queue) {
    res.status(404).json({ ok: false, error: "Queue not found." });
    return;
  }
  const body = req.body as Partial<QueueConfig>;
  if (body.name !== undefined) queue.name = String(body.name).trim() || queue.name;
  if (body.max_concurrent !== undefined) {
    queue.max_concurrent = Math.max(1, Math.min(16, Number(body.max_concurrent)));
  }
  if (body.is_active !== undefined) queue.is_active = Boolean(body.is_active);
  if (body.auto_start !== undefined) queue.auto_start = Boolean(body.auto_start);
  if (body.speed_limit_kbps !== undefined) {
    queue.speed_limit_kbps = Math.max(0, Number(body.speed_limit_kbps));
  }
  broadcast("queue_updated", queue as unknown as Record<string, unknown>);
  promoteQueuedDownloads();
  res.json({ ok: true, queue });
});

app.delete("/api/queues/:id", (req: Request, res: Response) => {
  if (req.params.id === "main") {
    res.status(400).json({ ok: false, error: "Cannot delete the default main queue." });
    return;
  }
  const idx = queues.findIndex((q) => q.id === req.params.id);
  if (idx === -1) {
    res.status(404).json({ ok: false, error: "Queue not found." });
    return;
  }
  queues.splice(idx, 1);
  for (const item of downloads) {
    if (item.queue_id === req.params.id) {
      item.queue_id = "main";
    }
  }
  res.json({ ok: true, deleted: true });
});

app.post("/api/queues/:id/start", (req: Request, res: Response) => {
  const queue = queues.find((q) => q.id === req.params.id);
  if (!queue) {
    res.status(404).json({ ok: false, error: "Queue not found." });
    return;
  }
  queue.is_active = true;
  for (const item of downloads) {
    if (item.queue_id === queue.id && item.status === "paused") {
      item.status = "queued";
      item.updated_at = nowIso();
      broadcast("download_updated", item as unknown as Record<string, unknown>);
    }
  }
  broadcast("queue_updated", queue as unknown as Record<string, unknown>);
  promoteQueuedDownloads();
  res.json({ ok: true, queue });
});

app.post("/api/queues/:id/stop", (req: Request, res: Response) => {
  const queue = queues.find((q) => q.id === req.params.id);
  if (!queue) {
    res.status(404).json({ ok: false, error: "Queue not found." });
    return;
  }
  queue.is_active = false;
  for (const item of downloads) {
    if (
      item.queue_id === queue.id &&
      (item.status === "downloading" || item.status === "queued")
    ) {
      item.status = "paused";
      item.speed = 0;
      item.eta = null;
      item.updated_at = nowIso();
      for (const seg of item.segments) {
        if (seg.status === "downloading") {
          seg.status = "paused";
          seg.speed = 0;
        }
      }
      broadcast("download_updated", item as unknown as Record<string, unknown>);
    }
  }
  broadcast("queue_updated", queue as unknown as Record<string, unknown>);
  res.json({ ok: true, queue });
});

app.post("/api/queues/:id/reorder", (req: Request, res: Response) => {
  const { download_ids } = req.body as { download_ids?: string[] };
  if (!Array.isArray(download_ids)) {
    res.status(400).json({ ok: false, error: "download_ids must be an array." });
    return;
  }
  download_ids.forEach((id, idx) => {
    const item = downloads.find((d) => d.id === id && d.queue_id === req.params.id);
    if (item) {
      item.queue_order = idx;
    }
  });
  const updated = downloads
    .filter((d) => d.queue_id === req.params.id)
    .sort((a, b) => a.queue_order - b.queue_order);
  res.json({ ok: true, downloads: updated });
});

// Schedules
app.get("/api/schedules", (_req: Request, res: Response) => {
  res.json({ ok: true, schedules });
});

app.post("/api/schedules", (req: Request, res: Response) => {
  const body = req.body as Partial<ScheduleTask>;
  const task: ScheduleTask = {
    id: makeId("sched"),
    name: body.name?.trim() || "Scheduled Download Window",
    target_type: body.target_type === "download" ? "download" : "queue",
    target_id: body.target_id || "main",
    start_time: body.start_time || "01:00",
    stop_time: body.stop_time ?? null,
    days_of_week: Array.isArray(body.days_of_week) ? body.days_of_week : [0, 1, 2, 3, 4, 5, 6],
    one_time_date: body.one_time_date ?? null,
    enabled: body.enabled !== false,
    post_action: body.post_action || "none",
    last_triggered_at: null,
    created_at: nowIso(),
  };
  schedules.push(task);
  res.status(201).json({ ok: true, schedule: task });
});

app.patch("/api/schedules/:id", (req: Request, res: Response) => {
  const task = schedules.find((s) => s.id === req.params.id);
  if (!task) {
    res.status(404).json({ ok: false, error: "Schedule not found." });
    return;
  }
  Object.assign(task, req.body);
  res.json({ ok: true, schedule: task });
});

app.delete("/api/schedules/:id", (req: Request, res: Response) => {
  const idx = schedules.findIndex((s) => s.id === req.params.id);
  if (idx === -1) {
    res.status(404).json({ ok: false, error: "Schedule not found." });
    return;
  }
  schedules.splice(idx, 1);
  res.json({ ok: true, deleted: true });
});

// Settings
app.get("/api/settings", (_req: Request, res: Response) => {
  res.json({ ok: true, settings });
});

app.patch("/api/settings", (req: Request, res: Response) => {
  const updates = req.body as Partial<AppSettings>;
  settings = {
    ...settings,
    ...updates,
    max_connections_per_download: Math.max(
      1,
      Math.min(32, Number(updates.max_connections_per_download ?? settings.max_connections_per_download))
    ),
    max_concurrent_downloads: Math.max(
      1,
      Math.min(16, Number(updates.max_concurrent_downloads ?? settings.max_concurrent_downloads))
    ),
    speed_limit_kbps: Math.max(0, Number(updates.speed_limit_kbps ?? settings.speed_limit_kbps)),
  };
  promoteQueuedDownloads();
  res.json({ ok: true, settings });
});

// Browser Integration
app.get("/api/browser/status", (_req: Request, res: Response) => {
  res.json({ ok: true, browser: browserStatus });
});

app.post("/api/browser/register", (req: Request, res: Response) => {
  const { brave_extension_id } = req.body as {
    chrome_extension_id?: string;
    brave_extension_id?: string;
  };
  browserStatus = {
    ...browserStatus,
    registered: {
      chrome: true,
      edge: true,
      brave: Boolean(brave_extension_id || browserStatus.registered?.brave),
      firefox: true,
    },
  };
  res.json({ ok: true, browser: browserStatus });
});

app.get("/api/browser/config", (_req: Request, res: Response) => {
  const config: BrowserConfig = {
    browser_integration_enabled: settings.browser_integration_enabled,
    show_floating_video_panel: settings.show_floating_video_panel !== false,
    excluded_domains: settings.excluded_domains || [],
  };
  res.json({ ok: true, config });
});

app.post("/api/browser/config", (req: Request, res: Response) => {
  const updates = req.body as Partial<BrowserConfig>;
  if (updates.browser_integration_enabled !== undefined) {
    settings.browser_integration_enabled = Boolean(updates.browser_integration_enabled);
  }
  if (updates.show_floating_video_panel !== undefined) {
    settings.show_floating_video_panel = Boolean(updates.show_floating_video_panel);
  }
  if (Array.isArray(updates.excluded_domains)) {
    settings.excluded_domains = updates.excluded_domains;
  }
  res.json({
    ok: true,
    config: {
      browser_integration_enabled: settings.browser_integration_enabled,
      show_floating_video_panel: settings.show_floating_video_panel !== false,
      excluded_domains: settings.excluded_domains || [],
    },
  });
});

// Auth & Mobile Session Endpoints
app.post("/api/auth/pairing-code", (req: Request, res: Response) => {
  const scopes = Array.isArray(req.body?.scopes)
    ? (req.body.scopes as string[])
    : ["downloads:read", "downloads:write", "queues:write", "schedules:write", "settings:read"];
  const code = String(crypto.randomInt(100000, 999999));
  const expiresIn = 300;
  res.json({
    ok: true,
    pairing: {
      code,
      expires_in: expiresIn,
      expires_at: new Date(Date.now() + expiresIn * 1000).toISOString(),
      scopes,
    },
  });
});

app.get("/api/auth/me", (_req: Request, res: Response) => {
  const current = mobileSessions.find((s) => s.is_current) || mobileSessions[0] || null;
  res.json({
    ok: true,
    auth: {
      mode: "mobile",
      device: current
        ? {
            id: current.device_id,
            name: current.device_name,
            platform: current.platform,
            scopes: current.scopes,
            created_at: current.created_at,
            last_seen_at: current.last_used_at,
          }
        : null,
      session_id: current?.id || null,
      scopes: current?.scopes || [
        "downloads:read",
        "downloads:write",
        "queues:write",
        "schedules:write",
        "settings:read",
        "settings:write",
        "files:read",
        "browser:read",
        "browser:write",
        "sessions:manage",
      ],
      tls_enabled: true,
    },
  });
});

app.get("/api/auth/sessions", (_req: Request, res: Response) => {
  res.json({ ok: true, sessions: mobileSessions });
});

app.delete("/api/auth/sessions/:id", (req: Request, res: Response) => {
  const idx = mobileSessions.findIndex((s) => s.id === req.params.id);
  if (idx !== -1) mobileSessions.splice(idx, 1);
  res.json({ ok: true, revoked: true });
});

app.post("/api/auth/logout", (_req: Request, res: Response) => {
  res.json({ ok: true });
});

app.post("/api/auth/logout-all", (_req: Request, res: Response) => {
  const count = mobileSessions.length;
  mobileSessions.length = 0;
  res.json({ ok: true, revoked_count: count });
});

app.post("/api/auth/ws-ticket", (_req: Request, res: Response) => {
  res.json({
    ok: true,
    ticket: crypto.randomBytes(16).toString("hex"),
    expires_in: 30,
  });
});

// -------------------- Server Boot (Vite Dev / Prod Static + WS) --------------------

async function startServer(): Promise<void> {
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  wss.on("connection", (ws: WebSocket) => {
    wsClients.add(ws);
    ws.on("close", () => {
      wsClients.delete(ws);
    });
    ws.on("error", () => {
      wsClients.delete(ws);
    });
  });

  server.on("upgrade", (req, socket, head) => {
    const pathname = (req.url || "").split("?")[0];
    if (pathname === "/ws") {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req);
      });
    } else if (IS_PROD) {
      socket.destroy();
    }
  });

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
  } else if (fs.existsSync(DIST_DIR)) {
    app.use(express.static(DIST_DIR));
    app.use((_req: Request, res: Response) => {
      res.sendFile(path.join(DIST_DIR, "index.html"));
    });
  }

  server.listen(PORT, HOST, () => {
    console.log(`HyperDownload Manager server listening on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start HyperDownload Manager server:", err);
  process.exit(1);
});
