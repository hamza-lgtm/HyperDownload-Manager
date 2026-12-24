import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { AuthMeResponse, ServerProfile } from "@shared/types";
import { mobileApi } from "../services/mobileApi";
import { mobileAuthService } from "../services/mobileAuthService";
import { mobileWsClient } from "../services/mobileWs";

interface AuthContextValue {
  loading: boolean;
  isAuthenticated: boolean;
  serverProfile: ServerProfile | null;
  authInfo: AuthMeResponse | null;
  revocationMessage: string | null;
  clearRevocationMessage: () => void;
  pairWithCode: (params: {
    serverUrl: string;
    allowInsecureLan: boolean;
    code: string;
    deviceName: string;
  }) => Promise<void>;
  loginWithApiToken: (params: {
    serverUrl: string;
    allowInsecureLan: boolean;
    apiToken: string;
    deviceName: string;
  }) => Promise<void>;
  refreshAuthInfo: () => Promise<void>;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [loading, setLoading] = useState(true);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [serverProfile, setServerProfile] = useState<ServerProfile | null>(null);
  const [authInfo, setAuthInfo] = useState<AuthMeResponse | null>(null);
  const [revocationMessage, setRevocationMessage] = useState<string | null>(null);

  useEffect(() => {
    mobileAuthService.setOnSessionRevoked((reason) => {
      mobileWsClient.disconnect();
      setIsAuthenticated(false);
      setAuthInfo(null);
      setRevocationMessage(reason);
    });
    return () => {
      mobileAuthService.setOnSessionRevoked(null);
    };
  }, []);

  const refreshAuthInfo = useCallback(async () => {
    try {
      const me = await mobileApi.getCurrentAuth();
      setAuthInfo(me);
    } catch {
      // Non-fatal during transient offline states
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const profile = await mobileAuthService.getServerProfile();
        if (mounted) setServerProfile(profile);
        const hasSession = await mobileAuthService.hasStoredSession();
        if (hasSession) {
          if (mounted) setIsAuthenticated(true);
          await refreshAuthInfo();
        }
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [refreshAuthInfo]);

  const pairWithCode = useCallback(
    async (params: {
      serverUrl: string;
      allowInsecureLan: boolean;
      code: string;
      deviceName: string;
    }) => {
      setRevocationMessage(null);
      const { profile } = await mobileAuthService.pairWithCode(params);
      setServerProfile(profile);
      setIsAuthenticated(true);
      await refreshAuthInfo();
    },
    [refreshAuthInfo]
  );

  const loginWithApiToken = useCallback(
    async (params: {
      serverUrl: string;
      allowInsecureLan: boolean;
      apiToken: string;
      deviceName: string;
    }) => {
      setRevocationMessage(null);
      const { profile } = await mobileAuthService.loginWithApiToken(params);
      setServerProfile(profile);
      setIsAuthenticated(true);
      await refreshAuthInfo();
    },
    [refreshAuthInfo]
  );

  const logout = useCallback(async () => {
    mobileWsClient.disconnect();
    await mobileAuthService.logout();
    setIsAuthenticated(false);
    setAuthInfo(null);
  }, []);

  const logoutAll = useCallback(async () => {
    try {
      await mobileApi.logoutAll();
    } catch {
      // Always wipe local session
    }
    mobileWsClient.disconnect();
    await mobileAuthService.clearLocalSession();
    setIsAuthenticated(false);
    setAuthInfo(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        loading,
        isAuthenticated,
        serverProfile,
        authInfo,
        revocationMessage,
        clearRevocationMessage: () => setRevocationMessage(null),
        pairWithCode,
        loginWithApiToken,
        refreshAuthInfo,
        logout,
        logoutAll,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
