import React from "react";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { SecurityProvider, useSecurity } from "./src/context/SecurityContext";
import { AuthProvider } from "./src/context/AuthContext";
import { DownloadsProvider } from "./src/context/DownloadsContext";
import { PrivacyShield } from "./src/security/privacyShield";
import { BiometricLockScreen } from "./src/components/BiometricLockScreen";
import { AppNavigator } from "./src/navigation/AppNavigator";

const ProtectedShell: React.FC = () => {
  const { prefs, isLocked, biometricCapability, unlockError, unlock } = useSecurity();

  return (
    <PrivacyShield enabled={prefs.screenshotProtectionEnabled}>
      <StatusBar style="light" />
      <AppNavigator />
      {isLocked && (
        <BiometricLockScreen
          label={biometricCapability.label}
          error={unlockError}
          onUnlock={unlock}
        />
      )}
    </PrivacyShield>
  );
};

export default function App() {
  return (
    <SafeAreaProvider>
      <SecurityProvider>
        <AuthProvider>
          <DownloadsProvider>
            <ProtectedShell />
          </DownloadsProvider>
        </AuthProvider>
      </SecurityProvider>
    </SafeAreaProvider>
  );
}
