import { BackendRealtimeClient } from "@shared/services/wsClient";
import type { WsEventMessage } from "@shared/types";
import { getConnectionConfig } from "./api";

export type { WsEventMessage };

export const wsClient = new BackendRealtimeClient({
  subscribeIpc: window.electronAPI?.onBackendEvent
    ? (callback) => window.electronAPI!.onBackendEvent!(callback)
    : undefined,
  getWsUrl: async () => {
    const cfg = await getConnectionConfig();
    return cfg.wsUrl;
  },
});
