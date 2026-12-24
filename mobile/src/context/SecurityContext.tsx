import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { AppState, AppStateStatus } from "react-native";
import {
  BiometricCapability,
  checkBiometricCapability,
  promptBiometricUnlock,
  shouldAutoLock,
} from "../security/biometricAuth";
import {
  DEFAULT_SECURITY_PREFS,
  secureStorage,
  StoredSecurityPrefs,
} from "../security/secureStorage";

interface SecurityContextValue {
  prefs: StoredSecurityPrefs;
  biometricCapability: BiometricCapability;
  isLocked: boolean;
  unlockError: string | null;
  unlock: () => Promise<boolean>;
  setBiometricEnabled: (enabled: boolean) => Promise<void>;
  setScreenshotProtectionEnabled: (enabled: boolean) => Promise<void>;
  setAutoLockSeconds: (seconds: number) => Promise<void>;
}

const SecurityContext = createContext<SecurityContextValue | null>(null);

export const SecurityProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [prefs, setPrefs] = useState<StoredSecurityPrefs>(DEFAULT_SECURITY_PREFS);
  const [biometricCapability, setBiometricCapability] = useState<BiometricCapability>({
    hasHardware: false,
    isEnrolled: false,
    available: false,
    label: "Biometrics",
  });
  const [isLocked, setIsLocked] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const backgroundedAtRef = useRef<number | null>(null);

  useEffect(() => {
    let mounted = true;
    Promise.all([secureStorage.getSecurityPrefs(), checkBiometricCapability()]).then(
      ([savedPrefs, cap]) => {
        if (!mounted) return;
        setPrefs(savedPrefs);
        setBiometricCapability(cap);
        if (savedPrefs.biometricEnabled && cap.available) {
          setIsLocked(true);
        }
      }
    );
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    const handleChange = (nextState: AppStateStatus) => {
      if (nextState === "background") {
        backgroundedAtRef.current = Date.now();
      } else if (nextState === "active") {
        if (
          prefs.biometricEnabled &&
          biometricCapability.available &&
          shouldAutoLock(backgroundedAtRef.current, prefs.autoLockSeconds)
        ) {
          setIsLocked(true);
          setUnlockError(null);
        }
        backgroundedAtRef.current = null;
      }
    };
    const sub = AppState.addEventListener("change", handleChange);
    return () => sub.remove();
  }, [prefs.biometricEnabled, prefs.autoLockSeconds, biometricCapability.available]);

  const unlock = useCallback(async (): Promise<boolean> => {
    setUnlockError(null);
    const res = await promptBiometricUnlock("Unlock HyperDownload Manager");
    if (res.success) {
      setIsLocked(false);
      return true;
    }
    setUnlockError(res.error || "Unable to verify identity.");
    return false;
  }, []);

  const persist = useCallback(async (next: StoredSecurityPrefs) => {
    setPrefs(next);
    await secureStorage.saveSecurityPrefs(next);
  }, []);

  const setBiometricEnabled = useCallback(
    async (enabled: boolean) => {
      if (enabled) {
        const cap = await checkBiometricCapability();
        setBiometricCapability(cap);
        if (!cap.available) {
          throw new Error("Biometric authentication is not enrolled on this device.");
        }
        const verify = await promptBiometricUnlock("Confirm identity to enable App Lock");
        if (!verify.success) {
          throw new Error(verify.error || "Verification cancelled.");
        }
      }
      await persist({ ...prefs, biometricEnabled: enabled });
    },
    [persist, prefs]
  );

  const setScreenshotProtectionEnabled = useCallback(
    async (enabled: boolean) => {
      await persist({ ...prefs, screenshotProtectionEnabled: enabled });
    },
    [persist, prefs]
  );

  const setAutoLockSeconds = useCallback(
    async (seconds: number) => {
      await persist({ ...prefs, autoLockSeconds: seconds });
    },
    [persist, prefs]
  );

  return (
    <SecurityContext.Provider
      value={{
        prefs,
        biometricCapability,
        isLocked,
        unlockError,
        unlock,
        setBiometricEnabled,
        setScreenshotProtectionEnabled,
        setAutoLockSeconds,
      }}
    >
      {children}
    </SecurityContext.Provider>
  );
};

export function useSecurity(): SecurityContextValue {
  const ctx = useContext(SecurityContext);
  if (!ctx) throw new Error("useSecurity must be used within SecurityProvider");
  return ctx;
}
