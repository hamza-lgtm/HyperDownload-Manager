import {
  AppSettings,
  BrowserIntegrationStatus,
  DownloadItem,
  DownloadStats,
  MediaInfo,
  ProbeResponse,
  QueueConfig,
  ScheduleTask,
} from "../types";

interface ConnectionConfig {
  baseUrl: string;
  wsUrl: string;
  token: string;
}

let cachedConfig: ConnectionConfig | null = null;

export async function getConnectionConfig(): Promise<ConnectionConfig> {
  if (cachedConfig) return cachedConfig;
  if (window.electronAPI) {
    cachedConfig = await window.electronAPI.getBackendConfig();
    return cachedConfig;
  }
  const wsProtocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  cachedConfig = {
    baseUrl: "",
    wsUrl: `${wsProtocol}//${window.location.host}/ws`,
    token: "",
  };
  return cachedConfig;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  // Prefer 100% portless Electron IPC + stdio pipe when running inside the desktop app
  if (window.electronAPI?.backendRequest) {
    const method = (options.method || "GET").toUpperCase();
    let parsedBody: unknown = undefined;
    if (typeof options.body === "string" && options.body.length > 0) {
      try {
        parsedBody = JSON.parse(options.body);
      } catch {
        parsedBody = options.body;
      }
    }
    return await window.electronAPI.backendRequest<T>(method, path, parsedBody);
  }

  const cfg = await getConnectionConfig();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string> | undefined),
  };
  if (cfg.token) {
    headers["X-Auth-Token"] = cfg.token;
  }

  const response = await fetch(`${cfg.baseUrl}${path}`, {
    ...options,
    headers,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || `Request failed with HTTP ${response.status}`);
  }
  return data as T;
}

export const api = {
  async getStats(): Promise<DownloadStats> {
    const res = await request<{ ok: boolean; stats: DownloadStats }>("/api/stats");
    return res.stats;
  },

  async listDownloads(): Promise<DownloadItem[]> {
    const res = await request<{ ok: boolean; downloads: DownloadItem[] }>("/api/downloads");
    return res.downloads;
  },

  async probeUrl(url: string, headers?: Record<string, string>): Promise<ProbeResponse> {
    const res = await request<{ ok: boolean; probe: ProbeResponse }>("/api/downloads/probe", {
      method: "POST",
      body: JSON.stringify({ url, headers }),
    });
    return res.probe;
  },

  async extractMedia(url: string): Promise<MediaInfo> {
    const res = await request<{ ok: boolean; media: MediaInfo }>(
      "/api/downloads/extract-media",
      {
        method: "POST",
        body: JSON.stringify({ url }),
      }
    );
    return res.media;
  },

  async createDownload(payload: {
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
  }): Promise<DownloadItem> {
    const res = await request<{ ok: boolean; download: DownloadItem }>("/api/downloads", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return res.download;
  },

  async pauseDownload(id: string): Promise<DownloadItem> {
    const res = await request<{ ok: boolean; download: DownloadItem }>(
      `/api/downloads/${id}/pause`,
      { method: "POST" }
    );
    return res.download;
  },

  async resumeDownload(id: string): Promise<DownloadItem> {
    const res = await request<{ ok: boolean; download: DownloadItem }>(
      `/api/downloads/${id}/resume`,
      { method: "POST" }
    );
    return res.download;
  },

  async retryDownload(id: string): Promise<DownloadItem> {
    const res = await request<{ ok: boolean; download: DownloadItem }>(
      `/api/downloads/${id}/retry`,
      { method: "POST" }
    );
    return res.download;
  },

  async refreshDownloadUrl(
    id: string,
    url: string,
    headers?: Record<string, string>
  ): Promise<DownloadItem> {
    const res = await request<{ ok: boolean; download: DownloadItem }>(
      `/api/downloads/${id}/refresh-url`,
      {
        method: "POST",
        body: JSON.stringify({ url, headers }),
      }
    );
    return res.download;
  },

  async deleteDownload(id: string, deleteFile = false): Promise<boolean> {
    const res = await request<{ ok: boolean; deleted: boolean }>(
      `/api/downloads/${id}?delete_file=${deleteFile}`,
      { method: "DELETE" }
    );
    return res.deleted;
  },

  async pauseAll(): Promise<void> {
    await request("/api/downloads/pause-all", { method: "POST" });
  },

  async resumeAll(): Promise<void> {
    await request("/api/downloads/resume-all", { method: "POST" });
  },

  async clearCompleted(): Promise<number> {
    const res = await request<{ ok: boolean; cleared: number }>(
      "/api/downloads/clear-completed",
      { method: "POST" }
    );
    return res.cleared;
  },

  async listQueues(): Promise<QueueConfig[]> {
    const res = await request<{ ok: boolean; queues: QueueConfig[] }>("/api/queues");
    return res.queues;
  },

  async createQueue(payload: {
    name: string;
    max_concurrent: number;
    is_active?: boolean;
    auto_start?: boolean;
    speed_limit_kbps?: number;
  }): Promise<QueueConfig> {
    const res = await request<{ ok: boolean; queue: QueueConfig }>("/api/queues", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return res.queue;
  },

  async updateQueue(id: string, payload: Partial<QueueConfig>): Promise<QueueConfig> {
    const res = await request<{ ok: boolean; queue: QueueConfig }>(`/api/queues/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
    return res.queue;
  },

  async deleteQueue(id: string): Promise<boolean> {
    const res = await request<{ ok: boolean; deleted: boolean }>(`/api/queues/${id}`, {
      method: "DELETE",
    });
    return res.deleted;
  },

  async startQueue(id: string): Promise<QueueConfig> {
    const res = await request<{ ok: boolean; queue: QueueConfig }>(
      `/api/queues/${id}/start`,
      { method: "POST" }
    );
    return res.queue;
  },

  async stopQueue(id: string): Promise<QueueConfig> {
    const res = await request<{ ok: boolean; queue: QueueConfig }>(
      `/api/queues/${id}/stop`,
      { method: "POST" }
    );
    return res.queue;
  },

  async reorderQueue(id: string, downloadIds: string[]): Promise<DownloadItem[]> {
    const res = await request<{ ok: boolean; downloads: DownloadItem[] }>(
      `/api/queues/${id}/reorder`,
      {
        method: "POST",
        body: JSON.stringify({ download_ids: downloadIds }),
      }
    );
    return res.downloads;
  },

  async listSchedules(): Promise<ScheduleTask[]> {
    const res = await request<{ ok: boolean; schedules: ScheduleTask[] }>("/api/schedules");
    return res.schedules;
  },

  async createSchedule(payload: Partial<ScheduleTask>): Promise<ScheduleTask> {
    const res = await request<{ ok: boolean; schedule: ScheduleTask }>("/api/schedules", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return res.schedule;
  },

  async updateSchedule(id: string, payload: Partial<ScheduleTask>): Promise<ScheduleTask> {
    const res = await request<{ ok: boolean; schedule: ScheduleTask }>(
      `/api/schedules/${id}`,
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      }
    );
    return res.schedule;
  },

  async deleteSchedule(id: string): Promise<boolean> {
    const res = await request<{ ok: boolean; deleted: boolean }>(`/api/schedules/${id}`, {
      method: "DELETE",
    });
    return res.deleted;
  },

  async getSettings(): Promise<AppSettings> {
    const res = await request<{ ok: boolean; settings: AppSettings }>("/api/settings");
    return res.settings;
  },

  async updateSettings(payload: Partial<AppSettings>): Promise<AppSettings> {
    const res = await request<{ ok: boolean; settings: AppSettings }>("/api/settings", {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
    return res.settings;
  },

  async getBrowserStatus(): Promise<BrowserIntegrationStatus> {
    const res = await request<{ ok: boolean; browser: BrowserIntegrationStatus }>(
      "/api/browser/status"
    );
    return res.browser;
  },

  async registerBrowserHosts(
    chromeExtensionId?: string,
    braveExtensionId?: string
  ): Promise<BrowserIntegrationStatus> {
    const res = await request<{ ok: boolean; browser: BrowserIntegrationStatus }>(
      "/api/browser/register",
      {
        method: "POST",
        body: JSON.stringify({
          chrome_extension_id: chromeExtensionId,
          brave_extension_id: braveExtensionId,
        }),
      }
    );
    return res.browser;
  },
};

