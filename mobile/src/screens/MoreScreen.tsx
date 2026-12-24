import React from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import {
  ChevronRight,
  Globe,
  History,
  LogOut,
  Settings,
  ShieldCheck,
} from "lucide-react-native";
import { colors, radius, spacing } from "@shared/theme/tokens";
import { useAuth } from "../context/AuthContext";
import { useDownloads } from "../context/DownloadsContext";
import { Badge, Button, Card, ScreenContainer } from "../components/ui/Primitives";

export type MoreRoute = "History" | "BrowserSync" | "SecuritySessions" | "Settings";

export const MoreScreen: React.FC<{ onNavigate: (route: MoreRoute) => void }> = ({
  onNavigate,
}) => {
  const { serverProfile, authInfo, logout } = useAuth();
  const { backendConnected, downloads } = useDownloads();
  const completedCount = downloads.filter((d) => d.status === "completed").length;

  const items: {
    route: MoreRoute;
    title: string;
    subtitle: string;
    icon: React.ReactNode;
    badge?: string;
  }[] = [
    {
      route: "History",
      title: "Download History",
      subtitle: "Verified SHA-256 digests, save & share files to this phone",
      icon: <History size={20} color={colors.emeraldLight} />,
      badge: completedCount > 0 ? String(completedCount) : undefined,
    },
    {
      route: "BrowserSync",
      title: "Browser Integration",
      subtitle: "Chrome, Edge, Brave & Firefox interception and exclusions",
      icon: <Globe size={20} color={colors.purpleLight} />,
    },
    {
      route: "SecuritySessions",
      title: "Security & Active Sessions",
      subtitle: "Biometrics, screenshot shield, TLS posture, remote revoke",
      icon: <ShieldCheck size={20} color={colors.accentHover} />,
    },
    {
      route: "Settings",
      title: "Engine Settings",
      subtitle: "Connections, speed limit, retries, proxy & categories",
      icon: <Settings size={20} color={colors.amberLight} />,
    },
  ];

  const handleLogout = () => {
    Alert.alert("Sign Out", "Disconnect this device and wipe stored session tokens?", [
      { text: "Cancel", style: "cancel" },
      { text: "Sign Out", style: "destructive", onPress: () => void logout() },
    ]);
  };

  return (
    <ScreenContainer>
      <ScrollView contentContainerStyle={styles.scroll}>
        <Text style={styles.title}>More</Text>

        <Card style={styles.serverCard}>
          <View style={styles.serverTop}>
            <View style={{ flex: 1 }}>
              <Text style={styles.serverTitle}>
                {authInfo?.device?.name || "Paired Mobile Device"}
              </Text>
              <Text style={styles.serverUrl} numberOfLines={1}>
                {serverProfile?.baseUrl || "Not connected"}
              </Text>
            </View>
            <Badge
              label={serverProfile?.isSecureTls ? "TLS" : "LAN HTTP"}
              variant={serverProfile?.isSecureTls ? "emerald" : "amber"}
            />
          </View>
          <View style={styles.statusRow}>
            <View
              style={[
                styles.dot,
                {
                  backgroundColor: backendConnected ? colors.emerald : colors.rose,
                },
              ]}
            />
            <Text style={styles.statusText}>
              {backendConnected ? "Connected to engine" : "Reconnecting..."}
            </Text>
          </View>
        </Card>

        <View style={styles.menuList}>
          {items.map((item) => (
            <Pressable
              key={item.route}
              onPress={() => onNavigate(item.route)}
              style={({ pressed }) => [
                styles.menuItem,
                pressed && { opacity: 0.85 },
              ]}
            >
              <View style={styles.iconBox}>{item.icon}</View>
              <View style={{ flex: 1 }}>
                <Text style={styles.menuTitle}>{item.title}</Text>
                <Text style={styles.menuSub}>{item.subtitle}</Text>
              </View>
              {item.badge ? <Badge label={item.badge} variant="emerald" /> : null}
              <ChevronRight size={18} color={colors.textMuted} />
            </Pressable>
          ))}
        </View>

        <Button
          variant="danger"
          size="lg"
          label="Sign Out of This Device"
          icon={<LogOut size={16} color={colors.roseLight} />}
          onPress={handleLogout}
        />
      </ScrollView>
    </ScreenContainer>
  );
};

const styles = StyleSheet.create({
  scroll: {
    padding: spacing.lg,
    gap: spacing.lg,
    paddingBottom: 32,
  },
  title: {
    color: colors.textPrimary,
    fontSize: 22,
    fontWeight: "800",
  },
  serverCard: {
    gap: 10,
  },
  serverTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  serverTitle: {
    color: colors.textPrimary,
    fontSize: 15,
    fontWeight: "700",
  },
  serverUrl: {
    color: colors.textSecondary,
    fontSize: 12,
    marginTop: 2,
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  statusText: {
    color: colors.textSecondary,
    fontSize: 12,
  },
  menuList: {
    gap: 10,
  },
  menuItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: colors.card,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
  },
  iconBox: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: colors.inputBg,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  menuTitle: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: "600",
  },
  menuSub: {
    color: colors.textMuted,
    fontSize: 11,
    marginTop: 2,
  },
});
