import React, { useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  DownloadCloud,
  Film,
  HardDrive,
  Pause,
  Play,
  Plus,
} from "lucide-react-native";
import type { DownloadItem } from "@shared/types";
import { colors, DOWNLOAD_CATEGORIES, radius, spacing } from "@shared/theme/tokens";
import { formatBytes } from "@shared/utils/formatters";
import { useDownloads } from "../context/DownloadsContext";
import { saveAndShareDownloadToDevice } from "../services/localFileService";
import { DownloadCard } from "../components/DownloadCard";
import { SpeedChart } from "../components/SpeedChart";
import { Badge, Button, Card, ProgressBar, ScreenContainer, SectionHeader } from "../components/ui/Primitives";

interface DashboardScreenProps {
  onOpenAddUrl: () => void;
  onOpenVideoExtract: () => void;
  onRefreshExpiredUrl: (item: DownloadItem) => void;
}

export const DashboardScreen: React.FC<DashboardScreenProps> = ({
  onOpenAddUrl,
  onOpenVideoExtract,
  onRefreshExpiredUrl,
}) => {
  const {
    downloads,
    stats,
    speedHistory,
    backendConnected,
    refreshing,
    refreshAll,
    pauseDownload,
    resumeDownload,
    retryDownload,
    deleteDownload,
    pauseAll,
    resumeAll,
    pushToast,
  } = useDownloads();
  const [savingId, setSavingId] = useState<string | null>(null);

  const activeDownloads = downloads.filter(
    (d) => d.status === "downloading" || d.status === "probing" || d.status === "assembling"
  );
  const completedCount = downloads.filter((d) => d.status === "completed").length;
  const failedCount = downloads.filter(
    (d) => d.status === "failed" || d.status === "expired_url"
  ).length;
  const totalBytes = downloads.reduce((acc, d) => acc + (d.downloaded_size || 0), 0);
  const currentSpeed = activeDownloads.reduce((acc, d) => acc + (d.speed || 0), 0);

  const handleSaveAndShare = async (item: DownloadItem) => {
    if (savingId) return;
    setSavingId(item.id);
    try {
      const res = await saveAndShareDownloadToDevice(item, { shareAfterSave: true });
      pushToast(
        res.sha256Verified ? "Saved & SHA-256 Verified" : "Saved to Device",
        item.filename,
        "success"
      );
    } catch (err) {
      pushToast("Error", err instanceof Error ? err.message : "Transfer failed", "error");
    } finally {
      setSavingId(null);
    }
  };

  return (
    <ScreenContainer>
      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void refreshAll()}
            tintColor={colors.accent}
          />
        }
      >
        {/* Header */}
        <View style={styles.topRow}>
          <View>
            <Text style={styles.title}>HyperDownload</Text>
            <Text style={styles.subtitle}>Multi-Segment Engine</Text>
          </View>
          <Badge
            label={backendConnected ? "Engine Online" : "Reconnecting"}
            variant={backendConnected ? "emerald" : "rose"}
          />
        </View>

        {/* Quick Actions */}
        <View style={styles.quickGrid}>
          <Button
            variant="primary"
            label="Add URL"
            icon={<Plus size={15} color={colors.slate950} />}
            style={styles.quickBtn}
            onPress={onOpenAddUrl}
          />
          <Button
            variant="secondary"
            label="Extract Video"
            icon={<Film size={15} color={colors.purpleLight} />}
            style={styles.quickBtn}
            onPress={onOpenVideoExtract}
          />
          <Button
            variant="outline"
            size="sm"
            label="Resume All"
            icon={<Play size={13} color={colors.emeraldLight} />}
            style={styles.quickBtn}
            onPress={() => void resumeAll()}
          />
          <Button
            variant="outline"
            size="sm"
            label="Pause All"
            icon={<Pause size={13} color={colors.amberLight} />}
            style={styles.quickBtn}
            onPress={() => void pauseAll()}
          />
        </View>

        {/* 2x2 KPI Grid */}
        <View style={styles.kpiGrid}>
          <Card style={styles.kpiCard}>
            <Activity size={18} color={colors.accentHover} />
            <Text style={styles.kpiVal}>{activeDownloads.length}</Text>
            <Text style={styles.kpiLabel}>Active Transfers</Text>
          </Card>
          <Card style={styles.kpiCard}>
            <CheckCircle2 size={18} color={colors.emeraldLight} />
            <Text style={styles.kpiVal}>{completedCount}</Text>
            <Text style={styles.kpiLabel}>Completed</Text>
          </Card>
          <Card style={styles.kpiCard}>
            <HardDrive size={18} color={colors.purpleLight} />
            <Text style={styles.kpiVal}>{formatBytes(totalBytes, 1)}</Text>
            <Text style={styles.kpiLabel}>Total Transferred</Text>
          </Card>
          <Card style={styles.kpiCard}>
            <AlertTriangle size={18} color={colors.amberLight} />
            <Text style={styles.kpiVal}>{failedCount}</Text>
            <Text style={styles.kpiLabel}>Failed / Expired</Text>
          </Card>
        </View>

        {/* Live Speed Chart */}
        <SpeedChart
          speedHistory={speedHistory}
          currentSpeed={currentSpeed}
          ffmpegAvailable={stats?.ffmpeg_available}
          bittorrentAvailable={stats?.bittorrent_available}
        />

        {/* Storage by Category */}
        <Card style={{ gap: 10 }}>
          <View style={styles.catHeader}>
            <DownloadCloud size={15} color={colors.purpleLight} />
            <Text style={styles.catTitle}>Storage by Category</Text>
          </View>
          {DOWNLOAD_CATEGORIES.map((cat) => {
            const catItems = downloads.filter((d) => d.category === cat);
            const catBytes = catItems.reduce((a, b) => a + (b.downloaded_size || 0), 0);
            const pct = totalBytes > 0 ? Math.min(100, (catBytes / totalBytes) * 100) : 0;
            return (
              <View key={cat} style={{ gap: 4 }}>
                <View style={styles.catRow}>
                  <Text style={styles.catName}>
                    {cat} <Text style={styles.catCount}>({catItems.length})</Text>
                  </Text>
                  <Text style={styles.catBytes}>{formatBytes(catBytes)}</Text>
                </View>
                <ProgressBar percent={pct} color={colors.accent} height={5} />
              </View>
            );
          })}
        </Card>

        {/* Recent & Active Downloads */}
        <View style={{ gap: 10 }}>
          <SectionHeader
            title="Active & Recent Downloads"
            subtitle="Tap any card to inspect live HTTP Range segments"
          />
          {downloads.slice(0, 6).map((item) => (
            <DownloadCard
              key={item.id}
              item={item}
              onPause={(id) => void pauseDownload(id)}
              onResume={(id) => void resumeDownload(id)}
              onRetry={(id) => void retryDownload(id)}
              onDelete={(id, delFile) => void deleteDownload(id, delFile)}
              onRefreshExpiredUrl={onRefreshExpiredUrl}
              onSaveAndShare={handleSaveAndShare}
            />
          ))}
        </View>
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
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  title: {
    color: colors.textPrimary,
    fontSize: 22,
    fontWeight: "800",
    letterSpacing: -0.4,
  },
  subtitle: {
    color: colors.textSecondary,
    fontSize: 12,
  },
  quickGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  quickBtn: {
    width: "48.6%",
  },
  kpiGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  kpiCard: {
    width: "48.4%",
    padding: 14,
    gap: 4,
  },
  kpiVal: {
    color: colors.textPrimary,
    fontSize: 20,
    fontWeight: "800",
    marginTop: 4,
    fontVariant: ["tabular-nums"],
  },
  kpiLabel: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: "500",
  },
  catHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  catTitle: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: "700",
  },
  catRow: {
    flexDirection: "row",
    justifyContent: "space-between",
  },
  catName: {
    color: colors.textPrimary,
    fontSize: 12,
    fontWeight: "500",
  },
  catCount: {
    color: colors.textMuted,
  },
  catBytes: {
    color: colors.textSecondary,
    fontSize: 11,
    fontVariant: ["tabular-nums"],
  },
});
