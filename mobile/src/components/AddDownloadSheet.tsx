import React, { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { CheckCircle2, Clipboard as ClipboardIcon, Sparkles } from "lucide-react-native";
import type { ProbeResponse, QueueConfig } from "@shared/types";
import { colors, DOWNLOAD_CATEGORIES, radius } from "@shared/theme/tokens";
import { formatBytes } from "@shared/utils/formatters";
import { validateDownloadUrl, validateSha256 } from "@shared/utils/validators";
import { mobileApi } from "../services/mobileApi";
import { Badge, BottomSheetModal, Button, StyledInput } from "./ui/Primitives";

interface AddDownloadSheetProps {
  visible: boolean;
  onClose: () => void;
  queues: QueueConfig[];
  defaultConnections: number;
  initialUrl?: string;
  onCreated: () => void;
  onSwitchToVideo: (url: string) => void;
}

const CATEGORIES = ["Auto", ...DOWNLOAD_CATEGORIES];
const CONNECTION_PRESETS = [1, 4, 8, 16, 32];

export const AddDownloadSheet: React.FC<AddDownloadSheetProps> = ({
  visible,
  onClose,
  queues,
  defaultConnections,
  initialUrl = "",
  onCreated,
  onSwitchToVideo,
}) => {
  const [url, setUrl] = useState(initialUrl);
  const [filename, setFilename] = useState("");
  const [category, setCategory] = useState("Auto");
  const [customDir, setCustomDir] = useState("");
  const [connections, setConnections] = useState(defaultConnections || 8);
  const [queueId, setQueueId] = useState(queues[0]?.id || "main");
  const [checksum, setChecksum] = useState("");
  const [scheduledAt, setScheduledAt] = useState("");
  const [probing, setProbing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [probeInfo, setProbeInfo] = useState<ProbeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (visible) {
      setUrl(initialUrl);
      setFilename("");
      setCategory("Auto");
      setCustomDir("");
      setChecksum("");
      setScheduledAt("");
      setConnections(defaultConnections || 8);
      setQueueId(queues[0]?.id || "main");
      setProbeInfo(null);
      setError(null);
    }
  }, [visible, initialUrl, defaultConnections, queues]);

  const handlePaste = async () => {
    const text = await Clipboard.getStringAsync();
    if (text) {
      setUrl(text.trim());
      setError(null);
    }
  };

  const handleProbe = async () => {
    const check = validateDownloadUrl(url);
    if (!check.valid) {
      setError(check.reason || "Invalid URL.");
      return;
    }
    setProbing(true);
    setError(null);
    try {
      const res = await mobileApi.probeUrl(url.trim());
      setProbeInfo(res);
      if (res.filename && !filename) setFilename(res.filename);
      if (res.category && category === "Auto") setCategory(res.category);
      if (res.is_media && res.media_info) {
        onClose();
        onSwitchToVideo(url.trim());
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to inspect URL.");
    } finally {
      setProbing(false);
    }
  };

  const handleSubmit = async (startImmediately: boolean) => {
    const urlCheck = validateDownloadUrl(url);
    if (!urlCheck.valid) {
      setError(urlCheck.reason || "Please enter a valid download URL.");
      return;
    }
    if (!validateSha256(checksum)) {
      setError("SHA-256 checksum must be exactly 64 hexadecimal characters.");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await mobileApi.createDownload({
        url: url.trim(),
        filename: filename.trim() || undefined,
        category: category === "Auto" ? undefined : category,
        custom_dir: customDir.trim() || undefined,
        connections,
        queue_id: queueId,
        start_immediately: startImmediately,
        checksum_sha256: checksum.trim() || undefined,
        scheduled_at: scheduledAt.trim() || undefined,
      });
      onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add download.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <BottomSheetModal
      visible={visible}
      onClose={onClose}
      title="Add New Download"
      subtitle="Multi-connection HTTP, Magnet links, or scheduled transfers."
    >
      <StyledInput
        label="Download URL or Magnet Link"
        value={url}
        onChangeText={setUrl}
        placeholder="https://example.com/file.zip or magnet:?xt=urn:btih:..."
        autoCapitalize="none"
        autoCorrect={false}
      />

      <View style={styles.inlineActions}>
        <Button
          variant="secondary"
          size="sm"
          label="Paste"
          icon={<ClipboardIcon size={14} color={colors.textPrimary} />}
          onPress={handlePaste}
        />
        <Button
          variant="outline"
          size="sm"
          label="Inspect URL"
          loading={probing}
          icon={<Sparkles size={14} color={colors.accentHover} />}
          onPress={handleProbe}
        />
      </View>

      {probeInfo && (
        <View style={styles.probeBanner}>
          <CheckCircle2 size={16} color={colors.emeraldLight} />
          <View style={{ flex: 1 }}>
            <Text style={styles.probeTitle} numberOfLines={1}>
              {probeInfo.filename}
            </Text>
            <Text style={styles.probeMeta}>
              {probeInfo.total_size > 0 ? formatBytes(probeInfo.total_size) : "Stream"}
            </Text>
          </View>
          <Badge
            label={
              probeInfo.is_torrent
                ? `BT (${probeInfo.tracker_count || 0})`
                : probeInfo.supports_range
                ? "Range 206"
                : "Single"
            }
            variant={
              probeInfo.is_torrent
                ? "purple"
                : probeInfo.supports_range
                ? "emerald"
                : "amber"
            }
          />
        </View>
      )}

      <StyledInput
        label="Save File Name (optional)"
        value={filename}
        onChangeText={setFilename}
        placeholder="Auto-detected from server"
      />

      <View style={styles.group}>
        <Text style={styles.groupLabel}>Category</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View style={styles.chipRow}>
            {CATEGORIES.map((c) => {
              const selected = category === c;
              return (
                <Pressable
                  key={c}
                  onPress={() => setCategory(c)}
                  style={[styles.chip, selected && styles.chipActive]}
                >
                  <Text
                    style={[styles.chipText, selected && styles.chipTextActive]}
                  >
                    {c}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </ScrollView>
      </View>

      <View style={styles.group}>
        <Text style={styles.groupLabel}>
          Parallel Connections ({connections})
        </Text>
        <View style={styles.chipRow}>
          {CONNECTION_PRESETS.map((n) => {
            const selected = connections === n;
            return (
              <Pressable
                key={n}
                onPress={() => setConnections(n)}
                style={[styles.chip, selected && styles.chipActive]}
              >
                <Text style={[styles.chipText, selected && styles.chipTextActive]}>
                  {n}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.group}>
        <Text style={styles.groupLabel}>Target Queue</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View style={styles.chipRow}>
            {queues.map((q) => {
              const selected = queueId === q.id;
              return (
                <Pressable
                  key={q.id}
                  onPress={() => setQueueId(q.id)}
                  style={[styles.chip, selected && styles.chipActive]}
                >
                  <Text
                    style={[styles.chipText, selected && styles.chipTextActive]}
                  >
                    {q.name}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </ScrollView>
      </View>

      <StyledInput
        label="Custom Subfolder (optional)"
        value={customDir}
        onChangeText={setCustomDir}
        placeholder="Must stay inside configured download dir"
      />

      <StyledInput
        label="Expected SHA-256 Checksum (optional)"
        value={checksum}
        onChangeText={setChecksum}
        placeholder="64 hex characters"
        autoCapitalize="none"
        autoCorrect={false}
      />

      <StyledInput
        label="Schedule Start Time (optional HH:MM)"
        value={scheduledAt}
        onChangeText={setScheduledAt}
        placeholder="e.g. 02:30"
      />

      {error ? <Text style={styles.errorBox}>{error}</Text> : null}

      <View style={styles.submitRow}>
        <Button
          variant="secondary"
          label="Add Paused"
          style={{ flex: 1 }}
          disabled={submitting}
          onPress={() => handleSubmit(false)}
        />
        <Button
          variant="primary"
          label={scheduledAt ? "Schedule" : "Start Now"}
          style={{ flex: 1 }}
          loading={submitting}
          onPress={() => handleSubmit(true)}
        />
      </View>
    </BottomSheetModal>
  );
};

const styles = StyleSheet.create({
  inlineActions: {
    flexDirection: "row",
    gap: 8,
  },
  probeBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 10,
    borderRadius: radius.md,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  probeTitle: {
    color: colors.textPrimary,
    fontSize: 12,
    fontWeight: "600",
  },
  probeMeta: {
    color: colors.textMuted,
    fontSize: 11,
  },
  group: {
    gap: 6,
  },
  groupLabel: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "600",
  },
  chipRow: {
    flexDirection: "row",
    gap: 8,
  },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.full,
    backgroundColor: colors.inputBg,
    borderWidth: 1,
    borderColor: colors.slate700,
  },
  chipActive: {
    backgroundColor: colors.accentMuted,
    borderColor: colors.accent,
  },
  chipText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "500",
  },
  chipTextActive: {
    color: colors.accentHover,
    fontWeight: "700",
  },
  errorBox: {
    color: colors.roseLight,
    backgroundColor: colors.roseMuted,
    borderWidth: 1,
    borderColor: colors.roseBorder,
    borderRadius: radius.md,
    padding: 10,
    fontSize: 12,
  },
  submitRow: {
    flexDirection: "row",
    gap: 10,
    marginTop: 4,
  },
});
