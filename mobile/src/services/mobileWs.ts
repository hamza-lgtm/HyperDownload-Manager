import { BackendRealtimeClient } from "@shared/services/wsClient";
import { deriveWsBaseUrl } from "../security/tlsGuard";
import { mobileApi } from "./mobileApi";
import { mobileAuthService } from "./mobileAuthService";

export const mobileWsClient = new BackendRealtimeClient({
  getWsUrl: async () => {
    const profile = await mobileAuthService.getServerProfile();
    if (!profile) {
      throw new Error("Server profile unavailable for WebSocket connection.");
    }
    // Always fetch a fresh 30-second single-use ticket before opening/reconnecting WebSocket
    const { ticket } = await mobileApi.requestWsTicket();
    const wsBase = deriveWsBaseUrl(profile.baseUrl);
    return `${wsBase}/ws?ticket=${encodeURIComponent(ticket)}`;
  },
});
