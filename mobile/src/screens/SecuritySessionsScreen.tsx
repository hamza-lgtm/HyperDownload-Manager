import React, { useCallback, useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { KeyRound, Lock, LogOut, ShieldCheck, Smartphone, Trash2 } from "lucide-react-native";
import type { MobileSessionInfo } from "@shared/types";
import { colors, radius, spacing } from "@shared/theme/tokens";
import { useAuth } from "../context/AuthContext";
import { useSecurity } from "../context/SecurityContext";
import { useDownloads } from "../context/DownloadsContext";
import { mobileApi } from "../services/mobileApi";
import { Badge, Button, Card, ScreenContainer, SectionHeader, SwitchRow } from "../components/ui/Primitives";

const AUTO_LOCK_OPTIONS = [
  { label: "Immediate", value: 0 },
  { label: "1 min", value: 60 },
  { label: "5 min", value: 300 },
  { label: "15 min", value: 900 },
];

export const SecuritySessionsScreen: React.FC = () => {
  const { serverProfile, authInfo, logoutAll } = useAuth();
  const {
    prefs,
    biometricCapability,
    setBiometricEnabled,
    setScreenshotProtectionEnabled,
    setAutoLockSeconds,
  } = useSecurity();
  const { pushToast } = useDownloads();
  const [sessions, setSessions] = useState<MobileSessionInfo[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const list = await mobileApi.listSessions();
      setSessions(list);
    } catch {
      // Ignore if scope missing
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const handleToggleBiometric = async (val: boolean) => {
    try {
      await setBiometricEnabled(val);
      pushToast(
        val ? "App Lock Enabled" : "App Lock Disabled",
        val ? `Protected by ${biometricCapability.label}` : "Biometric lock turned off.",
        "success"
      );
    } catch (err) {
      pushToast("Error", err instanceof Error ? err.message : "Failed", "error");
    }
  };

  const handleRevokeSession = (sess: MobileSessionInfo) => {
    Alert.alert(
      "Revoke Device Session",
      `Immediately sign out "${sess.device_name}"?`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Revoke",
          style: "destructive",
          onPress: async () => {
            try {
              await mobileApi.revokeSession(sess.id);
              pushToast("Revoked", sess.device_name, "info");
              await loadSessions();
            } catch (err) {
              pushToast("Error", err instanceof Error ? err.message : "Failed", "error");
            }
          },
        },
      ]
    );
  };

  const handleLogoutAll = () => {
    Alert.alert(
      "Sign Out All Devices",
      "Revoke every paired mobile session across all devices immediately?",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Revoke All",
          style: "destructive",
          onPress: () => void logoutAll(),
        },
      ]
    );
  };

  return (
    <ScreenContainer edges={["bottom", "left", "right"]}>
      <ScrollView contentContainerStyle={styles.scroll}>
        {/* Live Security Posture */}
        <Card style={{ gap: 10 }}>
          <View style={styles.titleRow}>
            <ShieldCheck size={18} color={colors.accentHover} />
            <Text style={styles.cardTitle}>Security Posture</Text>
          </View>
          <View style={styles.postureGrid}>
            <PostureRow
              label="Transport Encryption"
              value={serverProfile?.isSecureTls ? "TLS (HTTPS/WSS)" : "LAN HTTP"}
              ok={Boolean(serverProfile?.isSecureTls)}
            />
            <PostureRow
              label="Credential Storage"
              value="Hardware Keychain / Keystore"
              ok
            />
            <PostureRow
              label="Token Rotation"
              value="15m JWT + Reuse Detection"
              ok
            />
            <PostureRow
              label="WebSocket Auth"
              value="30s Single-Use Ticket"
              ok
            />
            <PostureRow
              label="App Backup Disabled"
              value="Android allowBackup=false"
              ok
            />
            <PostureRow
              label="Biometric Lock"
              value={prefs.biometricEnabled ? biometricCapability.label : "Off"}
              ok={prefs.biometricEnabled}
            />
          </View>
        </Card>

        {/* Device Protection Controls */}
        <Card style={{ gap: 10 }}>
          <View style={styles.titleRow}>
            <Lock size={16} color={colors.emeraldLight} />
            <Text style={styles.cardTitle}>Device Protection</Text>
          </View>

          <SwitchRow
            label={`Unlock with ${biometricCapability.label}`}
            description={
              biometricCapability.available
                ? "Require biometric or passcode when reopening the app."
                : "Enroll biometrics in your device settings to enable."
            }
            value={prefs.biometricEnabled}
            onValueChange={(v) => void handleToggleBiometric(v)}
          />

          <View style={{ gap: 6 }}>
            <Text style={styles.label}>Auto-Lock Timeout</Text>
            <View style={styles.pillRow}>
              {AUTO_LOCK_OPTIONS.map((opt) => {
                const active = prefs.autoLockSeconds === opt.value;
                return (
                  <Pressable
                    key={opt.value}
                    onPress={() => void setAutoLockSeconds(opt.value)}
                    style={[styles.pill, active && styles.pillActive]}
                  >
                    <Text style={[styles.pillText, active && styles.pillTextActive]}>
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <SwitchRow
            label="Screenshot & App-Switcher Shield"
            description="Block screenshots and hide transfer previews in multitasking."
            value={prefs.screenshotProtectionEnabled}
            onValueChange={(v) => void setScreenshotProtectionEnabled(v)}
          />
        </Card>

        {/* Active Scopes */}
        {authInfo && (
          <Card style={{ gap: 8 }}>
            <View style={styles.titleRow}>
              <KeyRound size={16} color={colors.purpleLight} />
              <Text style={styles.cardTitle}>Granted Scopes</Text>
            </View>
            <View style={styles.scopeWrap}>
              {authInfo.scopes.map((scope) => (
                <Badge key={scope} label={scope} variant="purple" />
              ))}
            </View>
          </Card>
        )}

        {/* Paired Devices & Sessions */}
        <Card style={{ gap: 10 }}>
          <SectionHeader
            title={`Active Sessions (${sessions.length})`}
            right={
              <Button
                size="sm"
                variant="outline"
                label="Refresh"
                loading={loadingSessions}
                onPress={() => void loadSessions()}
              />
            }
          />
          {sessions.map((sess) => (
            <View key={sess.id} style={styles.sessRow}>
              <Smartphone size={18} color={colors.accentHover} />
              <View style={{ flex: 1 }}>
                <View style={styles.sessTop}>
                  <Text style={styles.sessName}>{sess.device_name}</Text>
                  {sess.is_current ? <Badge label="This Device" variant="emerald" /> : null}
                </View>
                <Text style={styles.sessMeta}>
                  {sess.platform.toUpperCase()} • Last active{" "}
                  {new Date(sess.last_used_at).toLocaleString()}
                </Text>
              </View>
              {!sess.is_current && (
                <Button
                  size="sm"
                  variant="danger"
                  icon={<Trash2 size={13} color={colors.roseLight} />}
                  onPress={() => handleRevokeSession(sess)}
                />
              )}
            </View>
          ))}

          <Button
            variant="danger"
            label="Sign Out All Paired Devices"
            icon={<LogOut size={15} color={colors.roseLight} />}
            onPress={handleLogoutAll}
          />
        </Card>
      </ScrollView>
    </ScreenContainer>
  );
};

const PostureRow: React.FC<{ label: string; value: string; ok: boolean }> = ({
  label,
  value,
  ok,
}) => (
  <View style={styles.postureRow}>
    <Text style={styles.postureLabel}>{label}</Text>
    <Badge label={value} variant={ok ? "emerald" : "amber"} />
  </View>
);

const styles = StyleSheet.create({
  scroll: {
    padding: spacing.lg,
    gap: spacing.lg,
    paddingBottom: 32,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  cardTitle: {
    color: colors.textPrimary,
    fontSize: 15,
    fontWeight: "700",
  },
  postureGrid: {
    gap: 8,
  },
  postureRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  postureLabel: {
    color: colors.textSecondary,
    fontSize: 12,
  },
  label: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "600",
  },
  pillRow: {
    flexDirection: "row",
    gap: 6,
  },
  pill: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.slate700,
    backgroundColor: colors.inputBg,
    alignItems: "center",
  },
  pillActive: {
    backgroundColor: colors.accentMuted,
    borderColor: colors.accent,
  },
  pillText: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "600",
  },
  pillTextActive: {
    color: colors.accentHover,
  },
  scopeWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  sessRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 10,
    borderRadius: radius.md,
    backgroundColor: colors.inputBg,
    borderWidth: 1,
    borderColor: colors.border,
  },
  sessTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  sessName: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: "600",
  },
  sessMeta: {
    color: colors.textMuted,
    fontSize: 10,
    marginTop: 2,
  },
});
