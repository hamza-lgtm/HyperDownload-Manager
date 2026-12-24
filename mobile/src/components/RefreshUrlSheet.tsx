import React, { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { DownloadItem } from "@shared/types";
import { colors, radius } from "@shared/theme/tokens";
import { formatBytes } from "@shared/utils/formatters";
import { validateDownloadUrl } from "@shared/utils/validators";
import { mobileApi } from "../services/mobileApi";
import { BottomSheetModal, Button, StyledInput } from "./ui/Primitives";

interface RefreshUrlSheetProps {
  item: DownloadItem | null;
  onClose: () => void;
  onRefreshed: () => void;
}

export const RefreshUrlSheet: React.FC<RefreshUrlSheetProps> = ({
  item,
  onClose,
  onRefreshed,
}) => {
  const [newUrl, setNewUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (item) {
      setNewUrl(item.url);
      setError(null);
    }
  }, [item]);

  if (!item) return null;

  const handleRefresh = async () => {
    const check = validateDownloadUrl(newUrl);
    if (!check.valid) {
      setError(check.reason || "Invalid URL.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await mobileApi.refreshDownloadUrl(item.id, newUrl.trim());
      onRefreshed();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to refresh URL.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <BottomSheetModal
      visible={Boolean(item)}
      onClose={onClose}
      title="Refresh Expired Link"
      subtitle="Resume from preserved byte offsets without restarting."
    >
      <View style={styles.infoBox}>
        <Text style={styles.filename}>{item.filename}</Text>
        <Text style={styles.progress}>
          Preserved: {formatBytes(item.downloaded_size)} / {formatBytes(item.total_size)} (
          {item.progress.toFixed(1)}%)
        </Text>
      </View>

      <StyledInput
        label="New Signed / Refreshed URL"
        value={newUrl}
        onChangeText={setNewUrl}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder="Paste refreshed URL..."
      />

      {error ? <Text style={styles.errorText}>{error}</Text> : null}

      <View style={styles.actions}>
        <Button variant="ghost" label="Cancel" onPress={onClose} />
        <Button
          variant="primary"
          label="Update & Resume"
          loading={submitting}
          onPress={handleRefresh}
        />
      </View>
    </BottomSheetModal>
  );
};

const styles = StyleSheet.create({
  infoBox: {
    padding: 12,
    borderRadius: radius.md,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    gap: 4,
  },
  filename: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: "600",
  },
  progress: {
    color: colors.textSecondary,
    fontSize: 12,
  },
  errorText: {
    color: colors.roseLight,
    backgroundColor: colors.roseMuted,
    padding: 10,
    borderRadius: radius.md,
    fontSize: 12,
  },
  actions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 10,
  },
});
