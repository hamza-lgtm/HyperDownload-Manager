export * from "@shared/types";

export interface ElectronBridgeAPI {
  getBackendConfig: () => Promise<{ baseUrl: string; wsUrl: string; token: string }>;
  backendRequest?: <T>(method: string, path: string, body?: unknown) => Promise<T>;
  onBackendEvent?: (
    callback: (msg: { event: string; data: Record<string, unknown> }) => void
  ) => () => void;
  selectDirectory: (defaultPath?: string) => Promise<string | null>;
  showItemInFolder: (fullPath: string) => Promise<boolean>;
  openPath: (fullPath: string) => Promise<boolean>;
  readClipboardText: () => Promise<string>;
  showNotification: (title: string, body: string) => Promise<boolean>;
  focusWindow?: () => Promise<boolean>;
  quitApp: () => Promise<void>;
  onDeepLinkUrl: (callback: (url: string) => void) => () => void;
}

declare global {
  interface Window {
    electronAPI?: ElectronBridgeAPI;
  }
}
