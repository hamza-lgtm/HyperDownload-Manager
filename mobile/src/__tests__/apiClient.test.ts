jest.mock("react-native", () => ({
  Platform: { OS: "android" },
}));

jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(),
  getItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

import { HyperDownloadApiClient } from "@shared/services/apiClient";
import { createMobileApiTransport } from "../services/mobileApi";
import type { MobileAuthService } from "../services/mobileAuthService";

describe("HyperDownloadApiClient + Mobile Transport", () => {
  it("injects Bearer token, retries once after 401 refresh, and returns parsed payload", async () => {
    const authMock = {
      getServerProfile: jest.fn().mockResolvedValue({
        baseUrl: "https://hdm.example.com",
        allowInsecureLan: false,
        isSecureTls: true,
      }),
      getValidAccessToken: jest.fn().mockResolvedValue("expired.jwt.sig"),
      refreshTokens: jest.fn().mockResolvedValue("fresh.jwt.sig"),
    } as unknown as MobileAuthService;

    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({ ok: false, error: "Expired" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, downloads: [{ id: "dl_1", filename: "test.zip" }] }),
      }) as unknown as typeof fetch;

    const client = new HyperDownloadApiClient(
      createMobileApiTransport(authMock, fetchMock)
    );
    const downloads = await client.listDownloads();

    expect(downloads).toHaveLength(1);
    expect(downloads[0].id).toBe("dl_1");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(authMock.refreshTokens).toHaveBeenCalledTimes(1);

    const firstCallHeaders = (fetchMock as jest.Mock).mock.calls[0][1].headers;
    const secondCallHeaders = (fetchMock as jest.Mock).mock.calls[1][1].headers;
    expect(firstCallHeaders.Authorization).toBe("Bearer expired.jwt.sig");
    expect(secondCallHeaders.Authorization).toBe("Bearer fresh.jwt.sig");
  });

  it("propagates backend errors cleanly", async () => {
    const authMock = {
      getServerProfile: jest.fn().mockResolvedValue({
        baseUrl: "https://hdm.example.com",
        allowInsecureLan: false,
        isSecureTls: true,
      }),
      getValidAccessToken: jest.fn().mockResolvedValue("valid.jwt.sig"),
      refreshTokens: jest.fn(),
    } as unknown as MobileAuthService;

    const fetchMock = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ ok: false, error: "Requests to private IP addresses are blocked." }),
    }) as unknown as typeof fetch;

    const client = new HyperDownloadApiClient(
      createMobileApiTransport(authMock, fetchMock)
    );

    await expect(client.probeUrl("http://10.0.0.1/secret")).rejects.toThrow(
      "Requests to private IP addresses are blocked."
    );
  });
});
