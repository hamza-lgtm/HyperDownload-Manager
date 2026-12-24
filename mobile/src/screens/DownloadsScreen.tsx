import React, { useMemo, useState } from "react";
import {
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Film, Layers, Pause, Play, Plus, Trash2 } from "lucide-react-native";
import type { DownloadItem } from "@shared/types";
import { colors, DOWNLOAD_CATEGORIES, radius, spacing } from "@shared/theme/tokens";
import { useDownloads } from "../context/DownloadsContext";
import { saveAndShareDownloadToDevice } from "../services/localFileService";
import { DownloadCard } from "../components/DownloadCard";
import { Button, EmptyState, ScreenContainer, StyledInput } from "../components/ui/Primitives";

interface DownloadsScreenProps {
  onOpenAddUrl: () => void;
  onOpenVideoExtract: () => void;
  onRefreshExpiredUrl: (item: DownloadItem) => void;
}

const STATUS_TABS = [
  { id: "all", label: "All" },
  { id: "downloading", label: "Active" },
  { id: "paused", label: "Paused" },
  { id: "queued", label: "Queued" },
  { id: "completed", label: "Completed" },
  { id: "failed", label: "Failed" },
] as const;

const CATEGORIES = ["All", ...DOWNLOAD_CATEGORIES];

export const DownloadsScreen: React.FC<DownloadsScreenProps> = ({
  onOpenAddUrl,
  onOpenVideoExtract,
  onRefreshExpiredUrl,
}) => {
  const {
    downloads,
    refreshing,
    refreshAll,
    pauseDownload,
    resumeDownload,
    retryDownload,
    deleteDownload,
    pauseAll,
    resumeAll,
    clearCompleted,
    pushToast,
  } = useDownloads();

  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("All");
  const [status, setStatus] = useState<(typeof STATUS_TABS)[number]["id"]>("all");

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return downloads.filter((item) => {
      if (category !== "All" && item.category !== category) return false;
      if (status === "downloading") {
        if (
          item.status !== "downloading" &&
          item.status !== "probing" &&
          item.status !== "assembling"
        ) {
          return false;
        }
      } else if (status === "failed") {
        if (item.status !== "failed" && item.status !== "expired_url") return false;
      } else if (status !== "all" && item.status !== status) {
        return false;
      }
      if (q) {
        return (
          item.filename.toLowerCase().includes(q) ||
          item.url.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [downloads, category, status, search]);

  const handleSaveAndShare = async (item: DownloadItem) => {
    try {
      const res = await saveAndShareDownloadToDevice(item, { shareAfterSave: true });
      pushToast(
        res.sha256Verified ? "Saved & Verified" : "Saved to Phone",
        item.filename,
        "success"
      );
    } catch (err) {
      pushToast("Error", err instanceof Error ? err.message : "Failed", "error");
    }
  };

  return (
    <ScreenContainer>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <Text style={styles.title}>Downloads</Text>
          <Text style={styles.count}>{filtered.length} item(s)</Text>
        </View>

        <StyledInput
          value={search}
          onChangeText={setSearch}
          placeholder="Filter by filename, URL, or category..."
          autoCapitalize="none"
          autoCorrect={false}
        />

        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View style={styles.chipRow}>
            {STATUS_TABS.map((tab) => {
              const active = status === tab.id;
              return (
                <Pressable
                  key={tab.id}
                  onPress={() => setStatus(tab.id)}
                  style={[styles.tabPill, active && styles.tabPillActive]}
                >
                  <Text
                    style={[styles.tabText, active && styles.tabTextActive]}
                  >
                    {tab.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </ScrollView>

        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View style={styles.chipRow}>
            {CATEGORIES.map((c) => {
              const active = category === c;
              return (
                <Pressable
                  key={c}
                  onPress={() => setCategory(c)}
                  style={[styles.catChip, active && styles.catChipActive]}
                >
                  <Text style={[styles.catText, active && styles.catTextActive]}>
                    {c}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </ScrollView>

        <View style={styles.bulkRow}>
          <Button
            size="sm"
            variant="ghost"
            label="Resume All"
            icon={<Play size={13} color={colors.emeraldLight} />}
            onPress={() => void resumeAll()}
          />
          <Button
            size="sm"
            variant="ghost"
            label="Pause All"
            icon={<Pause size={13} color={colors.amberLight} />}
            onPress={() => void pauseAll()}
          />
          <Button
            size="sm"
            variant="ghost"
            label="Clear Done"
            icon={<Trash2 size={13} color={colors.textSecondary} />}
            onPress={() => void clearCompleted()}
          />
        </View>
      </View>

      <FlatList
        data={filtered}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        ItemSeparatorComponent={() => <View style={{ height: 10 }} />}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void refreshAll()}
            tintColor={colors.accent}
          />
        }
        renderItem={({ item }) => (
          <DownloadCard
            item={item}
            onPause={(id) => void pauseDownload(id)}
            onResume={(id) => void resumeDownload(id)}
            onRetry={(id) => void retryDownload(id)}
            onDelete={(id, delFile) => void deleteDownload(id, delFile)}
            onRefreshExpiredUrl={onRefreshExpiredUrl}
            onSaveAndShare={handleSaveAndShare}
          />
        )}
        ListEmptyComponent={
          <EmptyState
            icon={<Layers size={34} color={colors.textMuted} />}
            title="No downloads match this filter"
            subtitle="Tap + below to add an HTTP/Magnet link or extract a video stream."
          />
        }
      />

      {/* Dual Floating Action Buttons */}
      <View style={styles.fabContainer}>
        <Pressable style={styles.fabSecondary} onPress={onOpenVideoExtract}>
          <Film size={20} color={colors.purpleLight} />
        </Pressable>
        <Pressable style={styles.fabPrimary} onPress={onOpenAddUrl}>
          <Plus size={24} color={colors.slate950} />
        </Pressable>
      </View>
    </ScreenContainer>
  );
};

const styles = StyleSheet.create({
  header: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
    gap: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle,
    backgroundColor: colors.surface,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
  },
  title: {
    color: colors.textPrimary,
    fontSize: 22,
    fontWeight: "800",
  },
  count: {
    color: colors.textMuted,
    fontSize: 12,
  },
  chipRow: {
    flexDirection: "row",
    gap: 8,
  },
  tabPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.md,
    backgroundColor: colors.inputBg,
    borderWidth: 1,
    borderColor: colors.border,
  },
  tabPillActive: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },
  tabText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "600",
  },
  tabTextActive: {
    color: colors.slate950,
    fontWeight: "700",
  },
  catChip: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.full,
    backgroundColor: "transparent",
    borderWidth: 1,
    borderColor: colors.border,
  },
  catChipActive: {
    backgroundColor: colors.slate800,
    borderColor: colors.accentBorder,
  },
  catText: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: "500",
  },
  catTextActive: {
    color: colors.textPrimary,
    fontWeight: "600",
  },
  bulkRow: {
    flexDirection: "row",
    justifyContent: "space-between",
  },
  listContent: {
    padding: spacing.lg,
    paddingBottom: 96,
  },
  fabContainer: {
    position: "absolute",
    right: 18,
    bottom: 20,
    gap: 12,
    alignItems: "center",
  },
  fabSecondary: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: colors.modal,
    borderWidth: 1,
    borderColor: colors.purpleBorder,
    alignItems: "center",
    justifyContent: "center",
    elevation: 6,
  },
  fabPrimary: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
    elevation: 8,
  },
});
