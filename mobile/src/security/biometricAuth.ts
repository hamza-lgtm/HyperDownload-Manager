import * as LocalAuthentication from "expo-local-authentication";

export interface BiometricCapability {
  hasHardware: boolean;
  isEnrolled: boolean;
  available: boolean;
  label: string;
}

export async function checkBiometricCapability(): Promise<BiometricCapability> {
  try {
    const hasHardware = await LocalAuthentication.hasHardwareAsync();
    const isEnrolled = await LocalAuthentication.isEnrolledAsync();
    const types = await LocalAuthentication.supportedAuthenticationTypesAsync();
    let label = "Biometrics";
    if (types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION)) {
      label = "Face ID";
    } else if (types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT)) {
      label = "Fingerprint";
    } else if (types.includes(LocalAuthentication.AuthenticationType.IRIS)) {
      label = "Iris";
    }
    return {
      hasHardware,
      isEnrolled,
      available: hasHardware && isEnrolled,
      label,
    };
  } catch {
    return {
      hasHardware: false,
      isEnrolled: false,
      available: false,
      label: "Biometrics",
    };
  }
}

export async function promptBiometricUnlock(
  promptMessage = "Unlock HyperDownload Manager"
): Promise<{ success: boolean; error?: string }> {
  try {
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage,
      cancelLabel: "Cancel",
      fallbackLabel: "Use Device Passcode",
      disableDeviceFallback: false,
    });
    if (result.success) {
      return { success: true };
    }
    return {
      success: false,
      error: result.error === "user_cancel" ? "Authentication cancelled" : "Unlock failed",
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Biometric prompt error",
    };
  }
}

export function shouldAutoLock(
  backgroundedAtMs: number | null,
  autoLockSeconds: number,
  nowMs: number = Date.now()
): boolean {
  if (!backgroundedAtMs || autoLockSeconds <= 0) {
    return autoLockSeconds === 0 && backgroundedAtMs !== null;
  }
  return nowMs - backgroundedAtMs >= autoLockSeconds * 1000;
}
