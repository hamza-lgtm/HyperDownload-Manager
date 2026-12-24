import {
  AppSettings,
  AuthMeResponse,
  BrowserConfig,
  BrowserIntegrationStatus,
  DownloadItem,
  DownloadStats,
  MediaInfo,
  MobileSessionInfo,
  PairingCodeResponse,
  ProbeResponse,
  QueueConfig,
  ScheduleTask,
  WsTicketResponse,
} from "../types";

export interface ApiTransport {
  request<T>(method: string, path: string, body?: unknown): Promise<T>;
}

export interface CreateDownloadPayload {
  url: string;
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
}

export class HyperDownloadApiClient {
  constructor(private readonly transport: ApiTransport) {}

  private call<T>(method: string, path: string, body?: unknown): Promise<T> {
    return this.transport.request<T>(method, path, body);
  }

  async getStats(): Promise<DownloadStats> {
    const res = await this.call<{ ok: boolean; stats: DownloadStats }>("GET", "/api/stats");
    return res.stats;
  }

  async listDownloads(): Promise<DownloadItem[]> {
    const res = await this.call<{ ok: boolean; downloads: DownloadItem[] }>(
      "GET",
      "/api/downloads"
    );
    return res.downloads;
  }

  async getDownload(id: string): Promise<DownloadItem> {
    const res = await this.call<{ ok: boolean; download: DownloadItem }>(
      "GET",
      `/api/downloads/${encodeURIComponent(id)}`
    );
    return res.download;
  }

  async probeUrl(url: string, headers?: Record<string, string>): Promise<ProbeResponse> {
    const res = await this.call<{ ok: boolean; probe: ProbeResponse }>(
      "POST",
      "/api/downloads/probe",
      { url, headers }
    );
    return res.probe;
  }

  async extractMedia(url: string): Promise<MediaInfo> {
    const res = await this.call<{ ok: boolean; media: MediaInfo }>(
      "POST",
      "/api/downloads/extract-media",
      { url }
    );
    return res.media;
  }

  async createDownload(payload: CreateDownloadPayload): Promise<DownloadItem> {
    const res = await this.call<{ ok: boolean; download: DownloadItem }>(
      "POST",
      "/api/downloads",
      payload
    );
    return res.download;
  }

  async pauseDownload(id: string): Promise<DownloadItem> {
    const res = await this.call<{ ok: boolean; download: DownloadItem }>(
      "POST",
      `/api/downloads/${encodeURIComponent(id)}/pause`
    );
    return res.download;
  }

  async resumeDownload(id: string): Promise<DownloadItem> {
    const res = await this.call<{ ok: boolean; download: DownloadItem }>(
      "POST",
      `/api/downloads/${encodeURIComponent(id)}/resume`
    );
    return res.download;
  }

  async retryDownload(id: string): Promise<DownloadItem> {
    const res = await this.call<{ ok: boolean; download: DownloadItem }>(
      "POST",
      `/api/downloads/${encodeURIComponent(id)}/retry`
    );
    return res.download;
  }

  async refreshDownloadUrl(
    id: string,
    url: string,
    headers?: Record<string, string>
  ): Promise<DownloadItem> {
    const res = await this.call<{ ok: boolean; download: DownloadItem }>(
      "POST",
      `/api/downloads/${encodeURIComponent(id)}/refresh-url`,
      { url, headers }
    );
    return res.download;
  }

  async deleteDownload(id: string, deleteFile = false): Promise<boolean> {
    const res = await this.call<{ ok: boolean; deleted: boolean }>(
      "DELETE",
      `/api/downloads/${encodeURIComponent(id)}?delete_file=${deleteFile ? "true" : "false"}`
    );
    return res.deleted;
  }

  async pauseAll(): Promise<void> {
    await this.call("POST", "/api/downloads/pause-all");
  }

  async resumeAll(): Promise<void> {
    await this.call("POST", "/api/downloads/resume-all");
  }

  async clearCompleted(): Promise<number> {
    const res = await this.call<{ ok: boolean; cleared: number }>(
      "POST",
      "/api/downloads/clear-completed"
    );
    return res.cleared;
  }

  async listQueues(): Promise<QueueConfig[]> {
    const res = await this.call<{ ok: boolean; queues: QueueConfig[] }>("GET", "/api/queues");
    return res.queues;
  }

  async createQueue(payload: {
    name: string;
    max_concurrent: number;
    is_active?: boolean;
    auto_start?: boolean;
    speed_limit_kbps?: number;
  }): Promise<QueueConfig> {
    const res = await this.call<{ ok: boolean; queue: QueueConfig }>(
      "POST",
      "/api/queues",
      payload
    );
    return res.queue;
  }

  async updateQueue(id: string, payload: Partial<QueueConfig>): Promise<QueueConfig> {
    const res = await this.call<{ ok: boolean; queue: QueueConfig }>(
      "PATCH",
      `/api/queues/${encodeURIComponent(id)}`,
      payload
    );
    return res.queue;
  }

  async deleteQueue(id: string): Promise<boolean> {
    const res = await this.call<{ ok: boolean; deleted: boolean }>(
      "DELETE",
      `/api/queues/${encodeURIComponent(id)}`
    );
    return res.deleted;
  }

  async startQueue(id: string): Promise<QueueConfig> {
    const res = await this.call<{ ok: boolean; queue: QueueConfig }>(
      "POST",
      `/api/queues/${encodeURIComponent(id)}/start`
    );
    return res.queue;
  }

  async stopQueue(id: string): Promise<QueueConfig> {
    const res = await this.call<{ ok: boolean; queue: QueueConfig }>(
      "POST",
      `/api/queues/${encodeURIComponent(id)}/stop`
    );
    return res.queue;
  }

  async reorderQueue(id: string, downloadIds: string[]): Promise<DownloadItem[]> {
    const res = await this.call<{ ok: boolean; downloads: DownloadItem[] }>(
      "POST",
      `/api/queues/${encodeURIComponent(id)}/reorder`,
      { download_ids: downloadIds }
    );
    return res.downloads;
  }

  async listSchedules(): Promise<ScheduleTask[]> {
    const res = await this.call<{ ok: boolean; schedules: ScheduleTask[] }>(
      "GET",
      "/api/schedules"
    );
    return res.schedules;
  }

  async createSchedule(payload: Partial<ScheduleTask>): Promise<ScheduleTask> {
    const res = await this.call<{ ok: boolean; schedule: ScheduleTask }>(
      "POST",
      "/api/schedules",
      payload
    );
    return res.schedule;
  }

  async updateSchedule(id: string, payload: Partial<ScheduleTask>): Promise<ScheduleTask> {
    const res = await this.call<{ ok: boolean; schedule: ScheduleTask }>(
      "PATCH",
      `/api/schedules/${encodeURIComponent(id)}`,
      payload
    );
    return res.schedule;
  }

  async deleteSchedule(id: string): Promise<boolean> {
    const res = await this.call<{ ok: boolean; deleted: boolean }>(
      "DELETE",
      `/api/schedules/${encodeURIComponent(id)}`
    );
    return res.deleted;
  }

  async getSettings(): Promise<AppSettings> {
    const res = await this.call<{ ok: boolean; settings: AppSettings }>(
      "GET",
      "/api/settings"
    );
    return res.settings;
  }

  async updateSettings(payload: Partial<AppSettings>): Promise<AppSettings> {
    const res = await this.call<{ ok: boolean; settings: AppSettings }>(
      "PATCH",
      "/api/settings",
      payload
    );
    return res.settings;
  }

  async getBrowserStatus(): Promise<BrowserIntegrationStatus> {
    const res = await this.call<{ ok: boolean; browser: BrowserIntegrationStatus }>(
      "GET",
      "/api/browser/status"
    );
    return res.browser;
  }

  async registerBrowserHosts(
    chromeExtensionId?: string,
    braveExtensionId?: string
  ): Promise<BrowserIntegrationStatus> {
    const res = await this.call<{ ok: boolean; browser: BrowserIntegrationStatus }>(
      "POST",
      "/api/browser/register",
      {
        chrome_extension_id: chromeExtensionId,
        brave_extension_id: braveExtensionId,
      }
    );
    return res.browser;
  }

  async getBrowserConfig(): Promise<BrowserConfig> {
    const res = await this.call<{ ok: boolean; config: BrowserConfig }>(
      "GET",
      "/api/browser/config"
    );
    return res.config;
  }

  async updateBrowserConfig(payload: Partial<BrowserConfig>): Promise<BrowserConfig> {
    const res = await this.call<{ ok: boolean; config: BrowserConfig }>(
      "POST",
      "/api/browser/config",
      payload
    );
    return res.config;
  }

  // -------------------- Auth & Mobile Session Endpoints --------------------

  async createPairingCode(scopes?: string[]): Promise<PairingCodeResponse> {
    const res = await this.call<{ ok: boolean; pairing: PairingCodeResponse }>(
      "POST",
      "/api/auth/pairing-code",
      scopes ? { scopes } : {}
    );
    return res.pairing;
  }

  async getCurrentAuth(): Promise<AuthMeResponse> {
    const res = await this.call<{ ok: boolean; auth: AuthMeResponse }>(
      "GET",
      "/api/auth/me"
    );
    return res.auth;
  }

  async listSessions(): Promise<MobileSessionInfo[]> {
    const res = await this.call<{ ok: boolean; sessions: MobileSessionInfo[] }>(
      "GET",
      "/api/auth/sessions"
    );
    return res.sessions;
  }

  async revokeSession(sessionId: string): Promise<boolean> {
    const res = await this.call<{ ok: boolean; revoked: boolean }>(
      "DELETE",
      `/api/auth/sessions/${encodeURIComponent(sessionId)}`
    );
    return res.revoked;
  }

  async logout(): Promise<void> {
    await this.call("POST", "/api/auth/logout");
  }

  async logoutAll(): Promise<number> {
    const res = await this.call<{ ok: boolean; revoked_count: number }>(
      "POST",
      "/api/auth/logout-all"
    );
    return res.revoked_count;
  }

  async requestWsTicket(): Promise<WsTicketResponse> {
    const res = await this.call<{ ok: boolean; ticket: string; expires_in: number }>(
      "POST",
      "/api/auth/ws-ticket"
    );
    return { ticket: res.ticket, expires_in: res.expires_in };
  }
}
