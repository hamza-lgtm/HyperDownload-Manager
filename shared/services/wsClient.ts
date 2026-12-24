import { WsEventMessage } from "../types";

export type WsListener = (msg: WsEventMessage) => void;

export interface RealtimeTransport {
  /** Optional direct IPC subscription (e.g. Electron stdio bridge). */
  subscribeIpc?: (callback: (msg: WsEventMessage) => void) => () => void;
  /** Async factory returning a WebSocket URL (e.g. with a fresh 30s single-use ticket). */
  getWsUrl?: () => Promise<string>;
}

const BASE_BACKOFF_MS = 1500;
const MAX_BACKOFF_MS = 30000;

export class BackendRealtimeClient {
  private ws: WebSocket | null = null;
  private ipcUnsubscribe: (() => void) | null = null;
  private listeners = new Set<WsListener>();
  private reconnectTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private stopped = true;
  private paused = false;
  private retryCount = 0;

  constructor(private readonly transport: RealtimeTransport) {}

  private emit(msg: WsEventMessage): void {
    this.listeners.forEach((fn) => fn(msg));
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.paused) return;
    this.clearReconnectTimer();
    const delay = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, this.retryCount));
    this.retryCount = Math.min(this.retryCount + 1, 6);
    this.reconnectTimer = globalThis.setTimeout(() => {
      void this.connectInternal();
    }, delay);
  }

  private async connectInternal(): Promise<void> {
    if (this.stopped || this.paused) return;

    if (this.transport.subscribeIpc) {
      if (this.ipcUnsubscribe) {
        this.ipcUnsubscribe();
      }
      this.ipcUnsubscribe = this.transport.subscribeIpc((msg) => this.emit(msg));
      this.retryCount = 0;
      this.emit({ event: "ws_connected", data: {} });
      return;
    }

    if (!this.transport.getWsUrl) {
      return;
    }

    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }

    try {
      const wsUrl = await this.transport.getWsUrl();
      if (this.stopped || this.paused) return;

      const socket = new WebSocket(wsUrl);
      this.ws = socket;

      socket.onopen = () => {
        if (this.ws !== socket) return;
        this.retryCount = 0;
        this.emit({ event: "ws_connected", data: {} });
      };

      socket.onmessage = (ev) => {
        if (this.ws !== socket) return;
        try {
          const parsed = JSON.parse(String(ev.data)) as WsEventMessage;
          if (parsed && typeof parsed.event === "string") {
            this.emit(parsed);
          }
        } catch {
          // Ignore malformed frame
        }
      };

      socket.onclose = () => {
        if (this.ws !== socket) return;
        this.ws = null;
        this.emit({ event: "ws_disconnected", data: {} });
        this.scheduleReconnect();
      };

      socket.onerror = () => {
        if (this.ws !== socket) return;
        try {
          socket.close();
        } catch {
          // Ignore
        }
      };
    } catch {
      this.emit({ event: "ws_disconnected", data: {} });
      this.scheduleReconnect();
    }
  }

  public async connect(): Promise<void> {
    this.stopped = false;
    this.paused = false;
    this.retryCount = 0;
    await this.connectInternal();
  }

  public pause(): void {
    this.paused = true;
    this.clearReconnectTimer();
    if (this.ws) {
      const current = this.ws;
      this.ws = null;
      try {
        current.close();
      } catch {
        // Ignore
      }
    }
  }

  public resume(): void {
    if (this.stopped) return;
    if (!this.paused && this.ws) return;
    this.paused = false;
    this.retryCount = 0;
    void this.connectInternal();
  }

  public subscribe(listener: WsListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public disconnect(): void {
    this.stopped = true;
    this.paused = false;
    this.clearReconnectTimer();
    if (this.ipcUnsubscribe) {
      this.ipcUnsubscribe();
      this.ipcUnsubscribe = null;
    }
    if (this.ws) {
      const current = this.ws;
      this.ws = null;
      try {
        current.close();
      } catch {
        // Ignore
      }
    }
  }
}
