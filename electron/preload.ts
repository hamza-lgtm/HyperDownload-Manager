import { contextBridge, ipcRenderer } from "electron";

export interface BackendConnectionConfig {
  baseUrl: string;
  wsUrl: string;
  token: string;
}

export interface BackendEventPayload {
  event: string;
  data: Record<string, unknown>;
}

const electronAPI = {
  getBackendConfig: (): Promise<BackendConnectionConfig> =>
    ipcRenderer.invoke("backend:get-config"),

  backendRequest: <T>(
    method: string,
    path: string,
    body?: unknown
  ): Promise<T> =>
    ipcRenderer.invoke("backend:request", { method, path, body }),

  onBackendEvent: (
    callback: (msg: BackendEventPayload) => void
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: BackendEventPayload
    ) => {
      if (payload && typeof payload.event === "string") {
        callback(payload);
      }
    };
    ipcRenderer.on("backend:event", handler);
    return () => {
      ipcRenderer.removeListener("backend:event", handler);
    };
  },

  selectDirectory: (defaultPath?: string): Promise<string | null> =>
    ipcRenderer.invoke("dialog:select-directory", defaultPath),

  showItemInFolder: (fullPath: string): Promise<boolean> =>
    ipcRenderer.invoke("shell:show-item-in-folder", fullPath),

  openPath: (fullPath: string): Promise<boolean> =>
    ipcRenderer.invoke("shell:open-path", fullPath),

  readClipboardText: (): Promise<string> =>
    ipcRenderer.invoke("clipboard:read-text"),

  showNotification: (title: string, body: string): Promise<boolean> =>
    ipcRenderer.invoke("notification:show", { title, body }),

  focusWindow: (): Promise<boolean> => ipcRenderer.invoke("window:focus"),

  quitApp: (): Promise<void> => ipcRenderer.invoke("app:quit"),

  platform: process.platform,

  onDeepLinkUrl: (callback: (url: string) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, url: string) => {
      if (typeof url === "string") {
        callback(url);
      }
    };
    ipcRenderer.on("deep-link-url", handler);
    return () => {
      ipcRenderer.removeListener("deep-link-url", handler);
    };
  },

  onMenuAction: (callback: (action: string) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, action: string) => {
      if (typeof action === "string") {
        callback(action);
      }
    };
    ipcRenderer.on("menu:action", handler);
    return () => {
      ipcRenderer.removeListener("menu:action", handler);
    };
  },
};

contextBridge.exposeInMainWorld("electronAPI", Object.freeze(electronAPI));
