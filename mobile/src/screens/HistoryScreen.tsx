import React, { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { CheckCircle2, Share2, ShieldCheck, Trash2 } from "lucide-react-native";
import type { DownloadItem } from "@shared/types";
import { colors, radius, spacing } from "@shared/theme/tokens";
import { formatBytes } from "@shared/utils/formatters";
import { useDownloads } from "../context/DownloadsContext";
import { saveAndShareDownloadToDevice } from "../services/localFileService";
import { Badge, Button, Card, EmptyState, ProgressBar, ScreenContainer } from "../components/ui/Primitives";

export const HistoryScreen: React.FC = () => {
  const { downloads, deleteDownload, clearCompleted, pushToast } = useDownloads();
  const [transferProgress, setTransferProgress] = useState<Record<string, number>>({});
  const completed = downloads.filter((d) => d.status === "completed");

  const handleSaveAndShare = async (item: DownloadItem) => {
    setTransferProgress((prev) => ({ ...prev, [item.id]: 0.02 }));
    try {
      const res = await saveAndShareDownloadToDevice(item, {
        shareAfterSave: true,
        onProgress: (fraction) =>
          setTransferProgress((prev) => ({ ...prev, [item.id]: fraction })),
      });
      pushToast(
        res.sha256Verified ? "Saved & SHA-256 Verified" : "Saved to Phone",
        item.filename,
        "success"
      );
    } catch (err) {
      pushToast("Transfer Failed", err instanceof Error ? err.message : "Error", "error");
    } finally {
      setTransferProgress((prev) => {
        const copy = { ...prev };
        delete copy[item.id];
        return copy;
      });
    }
  };

  return (
    <ScreenContainer edges={["bottom", "left", "right"]}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.header}>
          <Text style={styles.subtitle}>
            Completed downloads persisted in SQLite with integrity digests.
          </Text>
          {completed.length > 0 && (
            <Button
              size="sm"
              variant="secondary"
              label="Clear All"
              icon={<Trash2 size={13} color={colors.textPrimary} />}
              onPress={() => void clearCompleted()}
            />
          )}
        </View>

        {completed.length === 0 ? (
          <EmptyState
            icon={<CheckCircle2 size={36} color={colors.textMuted} />}
            title="No completed downloads yet"
            subtitle="Finished items appear here ready to save and share."
          />
        ) : (
          completed.map((item) => {
            const prog = transferProgress[item.id];
            return (
              <Card key={item.id} style={{ gap: 8 }}>
                <View style={styles.topRow}>
                  <Text style={styles.filename} numberOfLines={2}>
                    {item.filename}
                  </Text>
                  <Badge label={item.category} variant="emerald" />
                </View>
                <Text style={styles.meta}>
                  {formatBytes(item.total_size || item.downloaded_size)}
                </Text>
                {item.destination ? (
                  <Text style={styles.path} numberOfLines={2}>
                    {item.destination}
                  </Text>
                ) : null}
                {item.checksum_sha256 ? (
                  <View style={styles.shaRow}>
                    <ShieldCheck size={13} color={colors.emeraldLight} />
                    <Text style={styles.shaText} numberOfLines={1}>
                      SHA-256: {item.checksum_sha256}
                    </Text>
                  </View>
                ) : null}
                {prog !== undefined ? (
                  <ProgressBar percent={prog * 100} color={colors.accent} height={5} />
                ) : null}
                <View style={styles.actions}>
                  <Button
                    size="sm"
                    variant="secondary"
                    label={prog !== undefined ? `${Math.round(prog * 100)}%` : "Save & Share"}
                    loading={prog !== undefined}
                    icon={<Share2 size={13} color={colors.accentHover} />}
                    onPress={() => void handleSaveAndShare(item)}
                  />
                  <Button
                    size="sm"
                    variant="danger"
                    icon={<Trash2 size={13} color={colors.roseLight} />}
                    onPress={() => void deleteDownload(item.id, false)}
                  />
                </View>
              </Card>
            );
          })
        )}
      </ScrollView>
    </ScreenContainer>
  );
};

const styles = StyleSheet.create({
  scroll: {
    padding: spacing.lg,
    gap: spacing.md,
    paddingBottom: 32,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  subtitle: {
    color: colors.textSecondary,
    fontSize: 12,
    flex: 1,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  filename: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: "600",
    flex: 1,
  },
  meta: {
    color: colors.textSecondary,
    fontSize: 11,
  },
  path: {
    color: colors.textMuted,
    fontSize: 10,
  },
  shaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: colors.emeraldMuted,
    borderRadius: radius.sm,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  shaText: {
    color: colors.emeraldLight,
    fontSize: 10,
    flex: 1,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
    marginTop: 4,
  },
});
