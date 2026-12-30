import { getConnectionConfig } from "./api";

export interface WsEventMessage {
  event: string;
  data: Record<string, unknown>;
}

type WsListener = (msg: WsEventMessage) => void;

export class BackendWebSocketClient {
  private ws: WebSocket | null = null;
  private ipcUnsubscribe: (() => void) | null = null;
  private listeners = new Set<WsListener>();
  private reconnectTimer: number | null = null;
  private stopped = false;

  public async connect(): Promise<void> {
    this.stopped = false;

    // 1. Prefer 100% portless Electron IPC + stdio pipe when running inside the desktop app
    if (window.electronAPI?.onBackendEvent) {
      if (this.ipcUnsubscribe) {
        this.ipcUnsubscribe();
      }
      this.ipcUnsubscribe = window.electronAPI.onBackendEvent((msg) => {
        this.listeners.forEach((fn) => fn(msg));
      });
      this.listeners.forEach((fn) => fn({ event: "ws_connected", data: {} }));
      return;
    }

    // 2. Fallback to WebSocket when opened in an external browser during development
    const cfg = await getConnectionConfig();
    try {
      this.ws = new WebSocket(cfg.wsUrl);
      this.ws.onopen = () => {
        this.listeners.forEach((fn) => fn({ event: "ws_connected", data: {} }));
      };
      this.ws.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(ev.data) as WsEventMessage;
          this.listeners.forEach((fn) => fn(parsed));
        } catch {
          // Ignore malformed frame
        }
      };
      this.ws.onclose = () => {
        if (!this.stopped) {
          this.reconnectTimer = window.setTimeout(() => {
            this.connect();
          }, 2000);
        }
      };
      this.ws.onerror = () => {
        this.ws?.close();
      };
    } catch {
      if (!this.stopped) {
        this.reconnectTimer = window.setTimeout(() => {
          this.connect();
        }, 2000);
      }
    }
  }

  public subscribe(listener: WsListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public disconnect(): void {
    this.stopped = true;
    if (this.ipcUnsubscribe) {
      this.ipcUnsubscribe();
      this.ipcUnsubscribe = null;
    }
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
  }
}

export const wsClient = new BackendWebSocketClient();
