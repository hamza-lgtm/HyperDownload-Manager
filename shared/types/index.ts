export type DownloadStatus =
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

export type DownloadCategory =
  | "Videos"
  | "Music"
  | "Documents"
  | "Archives"
  | "Programs"
  | "Images"
  | "Other";

export interface SegmentState {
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

export interface DownloadItem {
  id: string;
  url: string;
  filename: string;
  category: DownloadCategory | string;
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

export interface MediaFormatItem {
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

export interface MediaInfo {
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

export interface ProbeResponse {
  is_media: boolean;
  is_torrent?: boolean;
  url: string;
  filename: string;
  category: string;
  destination: string;
  total_size: number;
  supports_range: boolean;
  mime_type?: string | null;
  etag?: string | null;
  last_modified?: string | null;
  info_hash?: string;
  tracker_count?: number;
  media_info: MediaInfo | null;
}

export interface QueueConfig {
  id: string;
  name: string;
  max_concurrent: number;
  is_active: boolean;
  auto_start: boolean;
  speed_limit_kbps: number;
  created_at: string;
}

export interface ScheduleTask {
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

export interface AppSettings {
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
  confirm_browser_downloads?: boolean;
  show_floating_video_panel?: boolean;
  excluded_domains?: string[];
  user_agent: string;
  proxy_url: string;
  category_rules: Record<string, string[]>;
  category_dirs: Record<string, string>;
}

export interface CategoryStat {
  category: string;
  count: number;
  bytes: number;
}

export interface DownloadStats {
  total_count: number;
  completed_count: number;
  active_count: number;
  paused_count: number;
  queued_count: number;
  failed_count: number;
  total_bytes_downloaded: number;
  current_total_speed: number;
  ffmpeg_available: boolean;
  bittorrent_available?: boolean;
  categories: CategoryStat[];
}

export interface BrowserIntegrationStatus {
  host_name: string;
  manifests: {
    launcher: string;
    chromium_manifest: string;
    brave_manifest?: string;
    firefox_manifest: string;
  };
  registered?: {
    chrome: boolean;
    edge: boolean;
    brave?: boolean;
    firefox: boolean;
  };
  extensions_dir: {
    chrome_edge: string;
    brave?: string;
    firefox: string;
  };
  supported_browsers?: string[];
}

export interface BrowserConfig {
  browser_integration_enabled: boolean;
  show_floating_video_panel: boolean;
  excluded_domains: string[];
}

export interface ToastNotification {
  id: string;
  title: string;
  message: string;
  variant: "info" | "success" | "warning" | "error";
}

export type AppScreen =
  | "dashboard"
  | "downloads"
  | "queues"
  | "scheduler"
  | "history"
  | "browser"
  | "settings";

export interface BrowserDownloadPrompt {
  url: string;
  filename: string;
  category: string;
  is_media: boolean;
  format_id?: string | null;
  headers?: Record<string, string>;
}

export interface WsEventMessage {
  event: string;
  data: Record<string, unknown>;
}

// -------------------- Mobile Auth & Security Types --------------------

export type AuthScope =
  | "downloads:read"
  | "downloads:write"
  | "queues:write"
  | "schedules:write"
  | "settings:read"
  | "settings:write"
  | "files:read"
  | "browser:read"
  | "browser:write"
  | "sessions:manage";

export interface PairedDevice {
  id: string;
  name: string;
  platform: string;
  scopes: AuthScope[] | string[];
  created_at: string;
  last_seen_at: string;
}

export interface MobileSessionInfo {
  id: string;
  device_id: string;
  device_name: string;
  platform: string;
  scopes: string[];
  created_at: string;
  last_used_at: string;
  expires_at: string;
  is_current: boolean;
}

export interface TokenPair {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  session_id: string;
  device: PairedDevice;
}

export interface AuthMeResponse {
  mode: "mobile" | "admin";
  device: PairedDevice | null;
  session_id: string | null;
  scopes: string[];
  tls_enabled: boolean;
}

export interface PairingCodeResponse {
  code: string;
  expires_in: number;
  expires_at: string;
  scopes: string[];
}

export interface WsTicketResponse {
  ticket: string;
  expires_in: number;
}

export interface ServerProfile {
  baseUrl: string;
  allowInsecureLan: boolean;
  isSecureTls: boolean;
  label?: string;
}

export interface SecurityPosture {
  tlsEnabled: boolean;
  usingPrivateLanHttp: boolean;
  secureStoreActive: boolean;
  biometricAvailable: boolean;
  biometricEnabled: boolean;
  screenshotProtectionEnabled: boolean;
  autoLockSeconds: number;
  sessionActive: boolean;
}
