import React, { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { CheckCircle2, Globe, Terminal } from "lucide-react-native";
import type { BrowserConfig } from "@shared/types";
import { colors, radius, spacing } from "@shared/theme/tokens";
import { useDownloads } from "../context/DownloadsContext";
import { mobileApi } from "../services/mobileApi";
import { Badge, Button, Card, ScreenContainer, SectionHeader, StyledInput, SwitchRow } from "../components/ui/Primitives";

export const BrowserSyncScreen: React.FC = () => {
  const { browserStatus, refreshAll, pushToast } = useDownloads();
  const [config, setConfig] = useState<BrowserConfig>({
    browser_integration_enabled: true,
    show_floating_video_panel: true,
    excluded_domains: [],
  });
  const [domainsText, setDomainsText] = useState("");
  const [chromeExtId, setChromeExtId] = useState("knfhpjhafhkbdidmclonehyperdl0000");
  const [braveExtId, setBraveExtId] = useState("");
  const [saving, setSaving] = useState(false);
  const [registering, setRegistering] = useState(false);

  useEffect(() => {
    mobileApi
      .getBrowserConfig()
      .then((cfg) => {
        setConfig(cfg);
        setDomainsText((cfg.excluded_domains || []).join(", "));
      })
      .catch(() => {});
  }, []);

  const handleSaveConfig = async () => {
    setSaving(true);
    try {
      const excluded = domainsText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const updated = await mobileApi.updateBrowserConfig({
        ...config,
        excluded_domains: excluded,
      });
      setConfig(updated);
      pushToast("Saved", "Browser integration config updated.", "success");
    } catch (err) {
      pushToast("Error", err instanceof Error ? err.message : "Failed", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleRegister = async () => {
    setRegistering(true);
    try {
      await mobileApi.registerBrowserHosts(
        chromeExtId.trim(),
        braveExtId.trim() || undefined
      );
      await refreshAll();
      pushToast("Registered", "Native Messaging hosts registered.", "success");
    } catch (err) {
      pushToast("Error", err instanceof Error ? err.message : "Failed", "error");
    } finally {
      setRegistering(false);
    }
  };

  return (
    <ScreenContainer edges={["bottom", "left", "right"]}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <Card style={{ gap: 10 }}>
          <View style={styles.headerRow}>
            <Globe size={18} color={colors.purpleLight} />
            <Text style={styles.cardTitle}>Remote Browser Control</Text>
          </View>
          <SwitchRow
            label="Browser Download Interception"
            description="Capture downloads from Chrome, Edge, Brave, and Firefox"
            value={config.browser_integration_enabled}
            onValueChange={(v) =>
              setConfig({ ...config, browser_integration_enabled: v })
            }
          />
          <SwitchRow
            label="Floating Video Panel"
            description="Show download overlay on web video players"
            value={config.show_floating_video_panel}
            onValueChange={(v) =>
              setConfig({ ...config, show_floating_video_panel: v })
            }
          />
          <StyledInput
            label="Excluded Domains (comma-separated)"
            value={domainsText}
            onChangeText={setDomainsText}
            placeholder="example.com, intranet.local"
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Button
            variant="primary"
            label="Save Browser Rules"
            loading={saving}
            onPress={handleSaveConfig}
          />
        </Card>

        <Card style={{ gap: 12 }}>
          <SectionHeader
            title="Native Messaging Host"
            subtitle={browserStatus?.host_name || "com.hyperdownload.manager"}
            right={
              <Terminal size={18} color={colors.accentHover} />
            }
          />
          {browserStatus?.registered ? (
            <View style={styles.badgeRow}>
              <Badge
                label="Chrome"
                variant={browserStatus.registered.chrome ? "emerald" : "default"}
              />
              <Badge
                label="Edge"
                variant={browserStatus.registered.edge ? "emerald" : "default"}
              />
              <Badge
                label="Brave"
                variant={browserStatus.registered.brave ? "emerald" : "default"}
              />
              <Badge
                label="Firefox"
                variant={browserStatus.registered.firefox ? "emerald" : "default"}
              />
            </View>
          ) : null}

          <StyledInput
            label="Chrome / Edge Extension ID"
            value={chromeExtId}
            onChangeText={setChromeExtId}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <StyledInput
            label="Brave Extension ID (optional)"
            value={braveExtId}
            onChangeText={setBraveExtId}
            placeholder="Unpacked ID from brave://extensions"
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Button
            variant="secondary"
            label="Register Native Hosts"
            loading={registering}
            icon={<CheckCircle2 size={15} color={colors.emeraldLight} />}
            onPress={handleRegister}
          />
        </Card>

        <Card style={{ gap: 6 }}>
          <Text style={styles.cardTitle}>Supported Browsers</Text>
          <Text style={styles.note}>
            • Google Chrome & Microsoft Edge (Manifest V3)
          </Text>
          <Text style={styles.note}>• Brave Browser (Manifest V3)</Text>
          <Text style={styles.note}>• Mozilla Firefox (WebExtension)</Text>
          <Text style={styles.noteMuted}>
            Desktop extensions connect to the local host via portless file IPC bus.
          </Text>
        </Card>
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
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  cardTitle: {
    color: colors.textPrimary,
    fontSize: 15,
    fontWeight: "700",
  },
  badgeRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  note: {
    color: colors.textSecondary,
    fontSize: 12,
  },
  noteMuted: {
    color: colors.textMuted,
    fontSize: 11,
    marginTop: 4,
  },
});
