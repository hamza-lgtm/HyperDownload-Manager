import { ApiTransport, HyperDownloadApiClient } from "@shared/services/apiClient";
import { mobileAuthService, MobileAuthService } from "./mobileAuthService";

const DEFAULT_TIMEOUT_MS = 20000;

export function createMobileApiTransport(
  authService: MobileAuthService = mobileAuthService,
  fetchFn: typeof fetch = fetch
): ApiTransport {
  const execute = async (
    method: string,
    path: string,
    body: unknown,
    accessToken: string | null
  ): Promise<Response> => {
    const profile = await authService.getServerProfile();
    if (!profile) {
      throw new Error("Not connected to a HyperDownload server.");
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }

    const controller = new AbortController();
    const timer = globalThis.setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
    try {
      return await fetchFn(`${profile.baseUrl}${path}`, {
        method: method.toUpperCase(),
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } finally {
      globalThis.clearTimeout(timer);
    }
  };

  return {
    async request<T>(method: string, path: string, body?: unknown): Promise<T> {
      let token = await authService.getValidAccessToken();
      let response = await execute(method, path, body, token);

      // On 401, attempt a single-flight refresh and retry exactly once
      if (response.status === 401) {
        const refreshed = await authService.refreshTokens();
        if (!refreshed) {
          const errData = await response.json().catch(() => ({}));
          throw new Error(
            typeof errData.error === "string"
              ? errData.error
              : "Session expired. Please sign in again."
          );
        }
        response = await execute(method, path, body, refreshed);
      }

      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok === false) {
        throw new Error(
          typeof data.error === "string"
            ? data.error
            : `Request failed with HTTP ${response.status}`
        );
      }
      return data as T;
    },
  };
}

export const mobileApi = new HyperDownloadApiClient(createMobileApiTransport());
