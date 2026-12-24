jest.mock("react-native", () => ({
  Platform: { OS: "ios" },
}));

jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(),
  getItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

import type { ServerProfile } from "@shared/types";
import { AuthStorageAdapter, MobileAuthService } from "../services/mobileAuthService";

function createMemoryStorage(): AuthStorageAdapter & { data: Record<string, string | null> } {
  const data: Record<string, string | null> = {};
  let profile: ServerProfile | null = null;
  let expiry: number | null = null;
  return {
    data,
    async saveTokens(params) {
      data.access = params.accessToken;
      data.refresh = params.refreshToken;
      data.session = params.sessionId;
      expiry = Date.now() + params.expiresInSeconds * 1000;
    },
    async getAccessToken() {
      return data.access ?? null;
    },
    async getRefreshToken() {
      return data.refresh ?? null;
    },
    async getTokenExpiryMs() {
      return expiry;
    },
    async getSessionId() {
      return data.session ?? null;
    },
    async saveServerProfile(p) {
      profile = p;
    },
    async getServerProfile() {
      return profile;
    },
    async clearAllAuthSecrets() {
      data.access = null;
      data.refresh = null;
      data.session = null;
      expiry = null;
    },
  };
}

describe("MobileAuthService", () => {
  it("pairs via HTTPS and persists tokens in storage", async () => {
    const storage = createMemoryStorage();
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({
        ok: true,
        access_token: "jwt.1.sig",
        refresh_token: "ref_1",
        expires_in: 900,
        session_id: "sess_1",
        device: {
          id: "dev_1",
          name: "iPhone",
          platform: "ios",
          scopes: ["downloads:read"],
          created_at: "2026-12-24T00:00:00Z",
          last_seen_at: "2026-12-24T00:00:00Z",
        },
      }),
    }) as unknown as typeof fetch;

    const service = new MobileAuthService(storage, mockFetch);
    const result = await service.pairWithCode({
      serverUrl: "https://hdm.example.com",
      allowInsecureLan: false,
      code: "ABCD-EFGH",
      deviceName: "iPhone",
    });

    expect(result.tokens.session_id).toBe("sess_1");
    expect(await storage.getAccessToken()).toBe("jwt.1.sig");
    expect(await storage.getRefreshToken()).toBe("ref_1");
  });

  it("deduplicates concurrent refreshes with single-flight mutex", async () => {
    const storage = createMemoryStorage();
    await storage.saveServerProfile({
      baseUrl: "https://hdm.example.com",
      allowInsecureLan: false,
      isSecureTls: true,
    });
    await storage.saveTokens({
      accessToken: "old.jwt.sig",
      refreshToken: "old_ref",
      expiresInSeconds: -10,
      sessionId: "sess_1",
    });

    let fetchCalls = 0;
    const mockFetch = jest.fn().mockImplementation(async () => {
      fetchCalls += 1;
      await new Promise((r) => setTimeout(r, 30));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          access_token: "new.jwt.sig",
          refresh_token: "new_ref",
          expires_in: 900,
          session_id: "sess_1",
        }),
      };
    }) as unknown as typeof fetch;

    const service = new MobileAuthService(storage, mockFetch);
    const results = await Promise.all([
      service.refreshTokens(),
      service.refreshTokens(),
      service.refreshTokens(),
    ]);

    expect(fetchCalls).toBe(1);
    expect(results).toEqual(["new.jwt.sig", "new.jwt.sig", "new.jwt.sig"]);
    expect(await storage.getRefreshToken()).toBe("new_ref");
  });

  it("wipes secrets and triggers revocation callback when refresh returns 401", async () => {
    const storage = createMemoryStorage();
    await storage.saveServerProfile({
      baseUrl: "https://hdm.example.com",
      allowInsecureLan: false,
      isSecureTls: true,
    });
    await storage.saveTokens({
      accessToken: "old.jwt.sig",
      refreshToken: "reused_ref",
      expiresInSeconds: 0,
      sessionId: "sess_1",
    });

    const mockFetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({
        ok: false,
        error: "Session revoked due to refresh token reuse detection.",
      }),
    }) as unknown as typeof fetch;

    const onRevoked = jest.fn();
    const service = new MobileAuthService(storage, mockFetch);
    service.setOnSessionRevoked(onRevoked);

    const token = await service.refreshTokens();
    expect(token).toBeNull();
    expect(onRevoked).toHaveBeenCalledWith(
      "Session revoked due to refresh token reuse detection."
    );
    expect(await storage.getAccessToken()).toBeNull();
    expect(await storage.getRefreshToken()).toBeNull();
  });
});
