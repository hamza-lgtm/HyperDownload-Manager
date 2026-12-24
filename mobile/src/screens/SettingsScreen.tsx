import React, { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { FolderOpen, RotateCcw, Save, Sliders } from "lucide-react-native";
import type { AppSettings } from "@shared/types";
import { colors, spacing } from "@shared/theme/tokens";
import { useDownloads } from "../context/DownloadsContext";
import { mobileApi } from "../services/mobileApi";
import { Button, Card, ScreenContainer, StyledInput, SwitchRow } from "../components/ui/Primitives";

export const SettingsScreen: React.FC = () => {
  const { settings, setSettings, refreshAll, pushToast } = useDownloads();
  const [form, setForm] = useState<AppSettings | null>(settings);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (settings) setForm(settings);
  }, [settings]);

  if (!form) {
    return (
      <ScreenContainer edges={["bottom", "left", "right"]}>
        <View style={styles.loading}>
          <Text style={{ color: colors.textMuted }}>Loading engine settings...</Text>
        </View>
      </ScreenContainer>
    );
  }

  const handleSave = async () => {
    setSaving(true);
    try {
      const updated = await mobileApi.updateSettings(form);
      setSettings(updated);
      await refreshAll();
      pushToast("Settings Saved", "Applied to download engine.", "success");
    } catch (err) {
      pushToast("Error", err instanceof Error ? err.message : "Failed", "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <ScreenContainer edges={["bottom", "left", "right"]}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <Card style={{ gap: 12 }}>
          <View style={styles.titleRow}>
            <FolderOpen size={16} color={colors.accentHover} />
            <Text style={styles.cardTitle}>Storage & Organization</Text>
          </View>
          <StyledInput
            label="Default Download Directory"
            value={form.default_download_dir}
            onChangeText={(v) => setForm({ ...form, default_download_dir: v })}
            autoCapitalize="none"
          />
          <StyledInput
            label="Temporary Segment Directory (.parts)"
            value={form.temp_dir}
            onChangeText={(v) => setForm({ ...form, temp_dir: v })}
            autoCapitalize="none"
          />
          <SwitchRow
            label="Auto-Categorize Downloads"
            description="Route files into Videos, Music, Documents, Archives, Programs, Images, Other"
            value={form.auto_categorize}
            onValueChange={(v) => setForm({ ...form, auto_categorize: v })}
          />
        </Card>

        <Card style={{ gap: 12 }}>
          <View style={styles.titleRow}>
            <Sliders size={16} color={colors.purpleLight} />
            <Text style={styles.cardTitle}>Acceleration & Limits</Text>
          </View>
          <StyledInput
            label="Connections per Download (1–32)"
            value={String(form.max_connections_per_download)}
            onChangeText={(v) =>
              setForm({
                ...form,
                max_connections_per_download: Math.max(1, Math.min(32, Number(v) || 1)),
              })
            }
            keyboardType="number-pad"
          />
          <StyledInput
            label="Max Simultaneous Downloads (1–16)"
            value={String(form.max_concurrent_downloads)}
            onChangeText={(v) =>
              setForm({
                ...form,
                max_concurrent_downloads: Math.max(1, Math.min(16, Number(v) || 1)),
              })
            }
            keyboardType="number-pad"
          />
          <StyledInput
            label="Global Speed Limit (KB/s, 0 = Unlimited)"
            value={String(form.speed_limit_kbps)}
            onChangeText={(v) =>
              setForm({
                ...form,
                speed_limit_kbps: Math.max(0, Number(v) || 0),
              })
            }
            keyboardType="number-pad"
          />
          <SwitchRow
            label="Dynamic In-Flight Segment Splitting"
            description="Split slow remaining ranges when fast connections finish early"
            value={form.dynamic_segmentation}
            onValueChange={(v) => setForm({ ...form, dynamic_segmentation: v })}
          />
        </Card>

        <Card style={{ gap: 12 }}>
          <View style={styles.titleRow}>
            <RotateCcw size={16} color={colors.emeraldLight} />
            <Text style={styles.cardTitle}>Retries, Proxy & Browser</Text>
          </View>
          <StyledInput
            label="Max Automatic Retries"
            value={String(form.max_retries)}
            onChangeText={(v) =>
              setForm({ ...form, max_retries: Math.max(0, Number(v) || 0) })
            }
            keyboardType="number-pad"
          />
          <StyledInput
            label="Base Retry Delay (seconds)"
            value={String(form.retry_delay_seconds)}
            onChangeText={(v) =>
              setForm({ ...form, retry_delay_seconds: Math.max(1, Number(v) || 1) })
            }
            keyboardType="number-pad"
          />
          <StyledInput
            label="HTTP / SOCKS Proxy URL (optional)"
            value={form.proxy_url}
            onChangeText={(v) => setForm({ ...form, proxy_url: v })}
            placeholder="http://127.0.0.1:8080"
            autoCapitalize="none"
          />
          <StyledInput
            label="Custom User-Agent"
            value={form.user_agent}
            onChangeText={(v) => setForm({ ...form, user_agent: v })}
            autoCapitalize="none"
          />
          <SwitchRow
            label="Enable Browser Interception"
            value={form.browser_integration_enabled}
            onValueChange={(v) =>
              setForm({ ...form, browser_integration_enabled: v })
            }
          />
          <SwitchRow
            label="Confirm Browser Downloads"
            value={form.confirm_browser_downloads !== false}
            onValueChange={(v) =>
              setForm({ ...form, confirm_browser_downloads: v })
            }
          />
          <SwitchRow
            label="Show Floating Video Panel"
            value={form.show_floating_video_panel !== false}
            onValueChange={(v) =>
              setForm({ ...form, show_floating_video_panel: v })
            }
          />
        </Card>

        <Button
          variant="primary"
          size="lg"
          label="Save Engine Settings"
          loading={saving}
          icon={<Save size={16} color={colors.slate950} />}
          onPress={handleSave}
        />
      </ScrollView>
    </ScreenContainer>
  );
};

const styles = StyleSheet.create({
  scroll: {
    padding: spacing.lg,
    gap: spacing.lg,
    paddingBottom: 40,
  },
  loading: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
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
});
