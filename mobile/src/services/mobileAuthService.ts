import { Platform } from "react-native";
import type { ServerProfile, TokenPair } from "@shared/types";
import { secureStorage } from "../security/secureStorage";
import { validateServerEndpoint } from "../security/tlsGuard";

export interface AuthStorageAdapter {
  saveTokens(params: {
    accessToken: string;
    refreshToken: string;
    expiresInSeconds: number;
    sessionId: string;
  }): Promise<void>;
  getAccessToken(): Promise<string | null>;
  getRefreshToken(): Promise<string | null>;
  getTokenExpiryMs(): Promise<number | null>;
  getSessionId(): Promise<string | null>;
  saveServerProfile(profile: ServerProfile): Promise<void>;
  getServerProfile(): Promise<ServerProfile | null>;
  clearAllAuthSecrets(): Promise<void>;
}

const REQUEST_TIMEOUT_MS = 20000;
const REFRESH_SKEW_MS = 60000; // Refresh proactively 60s before expiry

export class MobileAuthService {
  private refreshInFlight: Promise<string | null> | null = null;
  private cachedProfile: ServerProfile | null = null;
  private onSessionRevoked: ((reason: string) => void) | null = null;

  constructor(
    private readonly storage: AuthStorageAdapter = secureStorage,
    private readonly fetchFn: typeof fetch = fetch
  ) {}

  public setOnSessionRevoked(handler: ((reason: string) => void) | null): void {
    this.onSessionRevoked = handler;
  }

  public async getServerProfile(): Promise<ServerProfile | null> {
    if (this.cachedProfile) return this.cachedProfile;
    this.cachedProfile = await this.storage.getServerProfile();
    return this.cachedProfile;
  }

  public async setServerProfile(profile: ServerProfile): Promise<void> {
    this.cachedProfile = profile;
    await this.storage.saveServerProfile(profile);
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs = REQUEST_TIMEOUT_MS
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await this.fetchFn(url, { ...init, signal: controller.signal });
    } finally {
      globalThis.clearTimeout(timer);
    }
  }

  private resolveValidatedProfile(rawUrl: string, allowInsecureLan: boolean): ServerProfile {
    const check = validateServerEndpoint(rawUrl, allowInsecureLan);
    if (!check.valid || !check.normalizedUrl) {
      throw new Error(check.error || "Invalid server URL.");
    }
    return {
      baseUrl: check.normalizedUrl,
      allowInsecureLan,
      isSecureTls: check.isSecureTls,
    };
  }

  private getPlatformLabel(): string {
    const os = Platform?.OS || "mobile";
    return os === "ios" ? "ios" : os === "android" ? "android" : "mobile";
  }

  public async pairWithCode(params: {
    serverUrl: string;
    allowInsecureLan: boolean;
    code: string;
    deviceName: string;
  }): Promise<{ profile: ServerProfile; tokens: TokenPair }> {
    const profile = this.resolveValidatedProfile(params.serverUrl, params.allowInsecureLan);
    const res = await this.fetchWithTimeout(`${profile.baseUrl}/api/auth/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: params.code.trim(),
        device_name: params.deviceName.trim() || "HyperDownload Mobile",
        platform: this.getPlatformLabel(),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `Pairing failed (HTTP ${res.status})`);
    }
    const tokens = data as TokenPair;
    await this.setServerProfile(profile);
    await this.storage.saveTokens({
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresInSeconds: tokens.expires_in,
      sessionId: tokens.session_id,
    });
    return { profile, tokens };
  }

  public async loginWithApiToken(params: {
    serverUrl: string;
    allowInsecureLan: boolean;
    apiToken: string;
    deviceName: string;
  }): Promise<{ profile: ServerProfile; tokens: TokenPair }> {
    const profile = this.resolveValidatedProfile(params.serverUrl, params.allowInsecureLan);
    const res = await this.fetchWithTimeout(`${profile.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_token: params.apiToken.trim(),
        device_name: params.deviceName.trim() || "HyperDownload Mobile",
        platform: this.getPlatformLabel(),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `Sign in failed (HTTP ${res.status})`);
    }
    const tokens = data as TokenPair;
    await this.setServerProfile(profile);
    await this.storage.saveTokens({
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresInSeconds: tokens.expires_in,
      sessionId: tokens.session_id,
    });
    return { profile, tokens };
  }

  public async getValidAccessToken(): Promise<string | null> {
    const accessToken = await this.storage.getAccessToken();
    const expiryMs = await this.storage.getTokenExpiryMs();
    if (accessToken && expiryMs && expiryMs - Date.now() > REFRESH_SKEW_MS) {
      return accessToken;
    }
    return await this.refreshTokens();
  }

  /**
   * Single-flight refresh mutex: deduplicates concurrent 401 refresh calls so rotated
   * refresh tokens are never submitted twice (which would trigger reuse revocation).
   */
  public async refreshTokens(): Promise<string | null> {
    if (this.refreshInFlight) {
      return await this.refreshInFlight;
    }
    this.refreshInFlight = this.performRefreshInternal().finally(() => {
      this.refreshInFlight = null;
    });
    return await this.refreshInFlight;
  }

  private async performRefreshInternal(): Promise<string | null> {
    const profile = await this.getServerProfile();
    const refreshToken = await this.storage.getRefreshToken();
    if (!profile || !refreshToken) {
      return null;
    }

    try {
      const res = await this.fetchWithTimeout(`${profile.baseUrl}/api/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });

      const data = await res.json().catch(() => ({}));
      if (res.status === 401 || res.status === 403) {
        await this.storage.clearAllAuthSecrets();
        const reason =
          typeof data.error === "string"
            ? data.error
            : "Your session has expired or been revoked. Please sign in again.";
        this.onSessionRevoked?.(reason);
        return null;
      }

      if (!res.ok || data.ok === false || !data.access_token) {
        return null;
      }

      const tokens = data as TokenPair;
      await this.storage.saveTokens({
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        expiresInSeconds: tokens.expires_in,
        sessionId: tokens.session_id,
      });
      return tokens.access_token;
    } catch {
      // Transient network outage — keep stored tokens so user can retry when back online
      return null;
    }
  }

  public async clearLocalSession(): Promise<void> {
    await this.storage.clearAllAuthSecrets();
  }

  public async logout(): Promise<void> {
    const profile = await this.getServerProfile();
    const token = await this.storage.getAccessToken();
    if (profile && token) {
      try {
        await this.fetchWithTimeout(
          `${profile.baseUrl}/api/auth/logout`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
          },
          5000
        );
      } catch {
        // Always clear local secrets even if server is unreachable
      }
    }
    await this.storage.clearAllAuthSecrets();
  }

  public async hasStoredSession(): Promise<boolean> {
    const [profile, refreshToken] = await Promise.all([
      this.getServerProfile(),
      this.storage.getRefreshToken(),
    ]);
    return Boolean(profile && refreshToken);
  }
}

export const mobileAuthService = new MobileAuthService();
