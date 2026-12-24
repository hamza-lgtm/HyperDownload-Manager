import React, { useEffect, useState } from "react";
import { AppState, AppStateStatus, StyleSheet, Text, View } from "react-native";
import * as ScreenCapture from "expo-screen-capture";
import { Shield } from "lucide-react-native";
import { colors } from "@shared/theme/tokens";

interface PrivacyShieldProps {
  enabled: boolean;
  children: React.ReactNode;
}

/**
 * Protects sensitive download activity from OS app-switcher snapshots and screenshots.
 */
export const PrivacyShield: React.FC<PrivacyShieldProps> = ({ enabled, children }) => {
  const [obscured, setObscured] = useState(false);

  useEffect(() => {
    if (!enabled) {
      ScreenCapture.allowScreenCaptureAsync().catch(() => {});
      return;
    }
    ScreenCapture.preventScreenCaptureAsync().catch(() => {});
    return () => {
      ScreenCapture.allowScreenCaptureAsync().catch(() => {});
    };
  }, [enabled]);

  useEffect(() => {
    const handleAppState = (nextState: AppStateStatus) => {
      setObscured(nextState === "inactive" || nextState === "background");
    };
    const sub = AppState.addEventListener("change", handleAppState);
    return () => sub.remove();
  }, []);

  return (
    <View style={styles.root}>
      {children}
      {obscured && (
        <View style={styles.overlay} pointerEvents="auto">
          <View style={styles.badge}>
            <Shield size={36} color={colors.accent} />
            <Text style={styles.title}>HyperDownload Manager</Text>
            <Text style={styles.subtitle}>Session protected</Text>
          </View>
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: colors.bg,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 9999,
  },
  badge: {
    alignItems: "center",
    gap: 10,
  },
  title: {
    color: colors.textPrimary,
    fontSize: 18,
    fontWeight: "700",
    letterSpacing: -0.3,
  },
  subtitle: {
    color: colors.textMuted,
    fontSize: 13,
  },
});
