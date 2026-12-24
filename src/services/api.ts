import { ApiTransport, HyperDownloadApiClient } from "@shared/services/apiClient";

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
  const origin = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:3000";
  const wsProtocol =
    typeof window !== "undefined" && window.location.protocol === "https:" ? "wss:" : "ws:";
  const host = typeof window !== "undefined" ? window.location.host : "127.0.0.1:3000";
  cachedConfig = {
    baseUrl: origin,
    wsUrl: `${wsProtocol}//${host}/ws`,
    token: "",
  };
  return cachedConfig;
}

const desktopTransport: ApiTransport = {
  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    // Prefer 100% portless Electron IPC + stdio pipe when running inside the desktop app
    if (window.electronAPI?.backendRequest) {
      return await window.electronAPI.backendRequest<T>(method.toUpperCase(), path, body);
    }

    const cfg = await getConnectionConfig();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (cfg.token) {
      headers["X-Auth-Token"] = cfg.token;
    }

    const response = await fetch(`${cfg.baseUrl}${path}`, {
      method: method.toUpperCase(),
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      throw new Error(data.error || `Request failed with HTTP ${response.status}`);
    }
    return data as T;
  },
};

export const api = new HyperDownloadApiClient(desktopTransport);
