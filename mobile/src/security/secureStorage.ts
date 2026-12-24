import * as SecureStore from "expo-secure-store";
import type { ServerProfile } from "@shared/types";

export const SECURE_KEYS = {
  ACCESS_TOKEN: "hdm_access_token",
  REFRESH_TOKEN: "hdm_refresh_token",
  TOKEN_EXPIRY: "hdm_token_expiry",
  SESSION_ID: "hdm_session_id",
  SERVER_PROFILE: "hdm_server_profile",
  SECURITY_PREFS: "hdm_security_prefs",
} as const;

const SECURE_STORE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export interface StoredSecurityPrefs {
  biometricEnabled: boolean;
  screenshotProtectionEnabled: boolean;
  autoLockSeconds: number;
}

export const DEFAULT_SECURITY_PREFS: StoredSecurityPrefs = {
  biometricEnabled: false,
  screenshotProtectionEnabled: true,
  autoLockSeconds: 60,
};

async function setItem(key: string, value: string): Promise<void> {
  await SecureStore.setItemAsync(key, value, SECURE_STORE_OPTIONS);
}

async function getItem(key: string): Promise<string | null> {
  return await SecureStore.getItemAsync(key, SECURE_STORE_OPTIONS);
}

async function deleteItem(key: string): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(key, SECURE_STORE_OPTIONS);
  } catch {
    // Ignore missing keys
  }
}

export const secureStorage = {
  async saveTokens(params: {
    accessToken: string;
    refreshToken: string;
    expiresInSeconds: number;
    sessionId: string;
  }): Promise<void> {
    const expiryEpochMs = Date.now() + Math.max(30, params.expiresInSeconds) * 1000;
    await Promise.all([
      setItem(SECURE_KEYS.ACCESS_TOKEN, params.accessToken),
      setItem(SECURE_KEYS.REFRESH_TOKEN, params.refreshToken),
      setItem(SECURE_KEYS.TOKEN_EXPIRY, String(expiryEpochMs)),
      setItem(SECURE_KEYS.SESSION_ID, params.sessionId),
    ]);
  },

  async getAccessToken(): Promise<string | null> {
    return await getItem(SECURE_KEYS.ACCESS_TOKEN);
  },

  async getRefreshToken(): Promise<string | null> {
    return await getItem(SECURE_KEYS.REFRESH_TOKEN);
  },

  async getTokenExpiryMs(): Promise<number | null> {
    const raw = await getItem(SECURE_KEYS.TOKEN_EXPIRY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  },

  async getSessionId(): Promise<string | null> {
    return await getItem(SECURE_KEYS.SESSION_ID);
  },

  async saveServerProfile(profile: ServerProfile): Promise<void> {
    await setItem(SECURE_KEYS.SERVER_PROFILE, JSON.stringify(profile));
  },

  async getServerProfile(): Promise<ServerProfile | null> {
    const raw = await getItem(SECURE_KEYS.SERVER_PROFILE);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as ServerProfile;
      if (!parsed || typeof parsed.baseUrl !== "string") return null;
      return parsed;
    } catch {
      return null;
    }
  },

  async saveSecurityPrefs(prefs: StoredSecurityPrefs): Promise<void> {
    await setItem(SECURE_KEYS.SECURITY_PREFS, JSON.stringify(prefs));
  },

  async getSecurityPrefs(): Promise<StoredSecurityPrefs> {
    const raw = await getItem(SECURE_KEYS.SECURITY_PREFS);
    if (!raw) return { ...DEFAULT_SECURITY_PREFS };
    try {
      const parsed = JSON.parse(raw) as Partial<StoredSecurityPrefs>;
      return {
        biometricEnabled: Boolean(parsed.biometricEnabled),
        screenshotProtectionEnabled:
          parsed.screenshotProtectionEnabled !== undefined
            ? Boolean(parsed.screenshotProtectionEnabled)
            : DEFAULT_SECURITY_PREFS.screenshotProtectionEnabled,
        autoLockSeconds:
          typeof parsed.autoLockSeconds === "number" && parsed.autoLockSeconds >= 0
            ? parsed.autoLockSeconds
            : DEFAULT_SECURITY_PREFS.autoLockSeconds,
      };
    } catch {
      return { ...DEFAULT_SECURITY_PREFS };
    }
  },

  async clearAllAuthSecrets(): Promise<void> {
    await Promise.all([
      deleteItem(SECURE_KEYS.ACCESS_TOKEN),
      deleteItem(SECURE_KEYS.REFRESH_TOKEN),
      deleteItem(SECURE_KEYS.TOKEN_EXPIRY),
      deleteItem(SECURE_KEYS.SESSION_ID),
    ]);
  },

  async clearServerProfile(): Promise<void> {
    await deleteItem(SECURE_KEYS.SERVER_PROFILE);
  },
};
