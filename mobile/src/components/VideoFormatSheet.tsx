import React, { useEffect, useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Download, Film, Music, Sparkles } from "lucide-react-native";
import type { MediaFormatItem, MediaInfo, QueueConfig } from "@shared/types";
import { colors, radius } from "@shared/theme/tokens";
import { formatBytes, formatDuration } from "@shared/utils/formatters";
import { validateDownloadUrl } from "@shared/utils/validators";
import { mobileApi } from "../services/mobileApi";
import { Badge, BottomSheetModal, Button, StyledInput } from "./ui/Primitives";

interface VideoFormatSheetProps {
  visible: boolean;
  onClose: () => void;
  queues: QueueConfig[];
  initialUrl?: string;
  onCreated: () => void;
}

const FILTERS = [
  { id: "all", label: "All" },
  { id: "combined", label: "Video + Audio" },
  { id: "video_only", label: "Video (FFmpeg)" },
  { id: "audio_only", label: "Audio Only" },
] as const;

export const VideoFormatSheet: React.FC<VideoFormatSheetProps> = ({
  visible,
  onClose,
  queues,
  initialUrl = "",
  onCreated,
}) => {
  const [url, setUrl] = useState(initialUrl);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [mediaInfo, setMediaInfo] = useState<MediaInfo | null>(null);
  const [selectedFormatId, setSelectedFormatId] = useState("best");
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["id"]>("all");
  const [queueId, setQueueId] = useState("media");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (visible) {
      setUrl(initialUrl);
      setMediaInfo(null);
      setError(null);
      setSelectedFormatId("best");
      setQueueId(queues.find((q) => q.id === "media")?.id || queues[0]?.id || "main");
      if (initialUrl) {
        void analyze(initialUrl);
      }
    }
  }, [visible, initialUrl]);

  const analyze = async (target: string) => {
    const check = validateDownloadUrl(target);
    if (!check.valid) {
      setError(check.reason || "Invalid URL.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const info = await mobileApi.extractMedia(target.trim());
      setMediaInfo(info);
      setSelectedFormatId(info.formats[0]?.format_id || "best");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to extract media streams.");
    } finally {
      setLoading(false);
    }
  };

  const handleDownload = async () => {
    const check = validateDownloadUrl(url);
    if (!check.valid) {
      setError(check.reason || "Invalid URL.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const chosen: MediaFormatItem | undefined = mediaInfo?.formats.find(
        (f) => f.format_id === selectedFormatId
      );
      const isAudioOnly = chosen?.stream_type === "audio_only";
      const ext = isAudioOnly ? chosen?.ext || "m4a" : "mp4";
      const title = mediaInfo?.title || "media_stream";
      const resTag =
        chosen && chosen.resolution && chosen.resolution !== "unknown"
          ? ` [${chosen.resolution}]`
          : "";

      await mobileApi.createDownload({
        url: url.trim(),
        filename: `${title}${resTag}.${ext}`,
        category: isAudioOnly ? "Music" : "Videos",
        queue_id: queueId,
        is_media: true,
        format_id: selectedFormatId,
        start_immediately: true,
      });
      onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start media download.");
    } finally {
      setSubmitting(false);
    }
  };

  const formats =
    mediaInfo?.formats.filter(
      (f) => filter === "all" || f.stream_type === filter
    ) || [];

  return (
    <BottomSheetModal
      visible={visible}
      onClose={onClose}
      title="Video & Audio Extractor"
      subtitle="yt-dlp + FFmpeg stream selection and automatic track merging."
    >
      <StyledInput
        label="Media URL"
        value={url}
        onChangeText={setUrl}
        placeholder="YouTube, Vimeo, Twitch, TikTok, or .m3u8 URL"
        autoCapitalize="none"
        autoCorrect={false}
      />

      <Button
        variant="secondary"
        label="Analyze Streams"
        loading={loading}
        icon={<Sparkles size={14} color={colors.purpleLight} />}
        onPress={() => analyze(url)}
      />

      {mediaInfo && (
        <View style={{ gap: 12 }}>
          <View style={styles.metaCard}>
            {mediaInfo.thumbnail ? (
              <Image
                source={{ uri: mediaInfo.thumbnail }}
                style={styles.thumb}
                resizeMode="cover"
              />
            ) : (
              <View style={[styles.thumb, styles.thumbPlaceholder]}>
                <Film size={24} color={colors.purpleLight} />
              </View>
            )}
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={styles.mediaTitle} numberOfLines={2}>
                {mediaInfo.title}
              </Text>
              <View style={styles.badgeLine}>
                <Badge label={mediaInfo.extractor} variant="purple" />
                <Text style={styles.metaSub}>
                  {formatDuration(mediaInfo.duration)}
                </Text>
              </View>
            </View>
          </View>

          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <View style={styles.chipRow}>
              {FILTERS.map((f) => {
                const active = filter === f.id;
                return (
                  <Pressable
                    key={f.id}
                    onPress={() => setFilter(f.id)}
                    style={[styles.chip, active && styles.chipActive]}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>
                      {f.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </ScrollView>

          <View style={styles.formatList}>
            {formats.map((fmt) => {
              const selected = selectedFormatId === fmt.format_id;
              return (
                <Pressable
                  key={fmt.format_id}
                  onPress={() => setSelectedFormatId(fmt.format_id)}
                  style={[styles.formatRow, selected && styles.formatRowSelected]}
                >
                  {fmt.stream_type === "audio_only" ? (
                    <Music size={15} color="#f472b6" />
                  ) : (
                    <Film size={15} color={colors.purpleLight} />
                  )}
                  <View style={{ flex: 1 }}>
                    <Text style={styles.fmtRes}>
                      {fmt.resolution}{" "}
                      <Text style={styles.fmtExt}>{fmt.ext.toUpperCase()}</Text>
                      {fmt.fps ? ` • ${fmt.fps}fps` : ""}
                    </Text>
                    <Text style={styles.fmtCodec} numberOfLines={1}>
                      {fmt.vcodec !== "none" ? fmt.vcodec.split(".")[0] : "audio"}
                      {fmt.acodec !== "none"
                        ? ` + ${fmt.acodec.split(".")[0]}`
                        : fmt.stream_type === "video_only"
                        ? " + AAC merge"
                        : ""}
                    </Text>
                  </View>
                  <Text style={styles.fmtSize}>
                    {fmt.filesize ? formatBytes(fmt.filesize) : "Auto"}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      )}

      {error ? <Text style={styles.errorBox}>{error}</Text> : null}

      <Button
        variant="primary"
        size="lg"
        label="Download Selected Stream"
        loading={submitting}
        disabled={!url.trim()}
        icon={<Download size={16} color={colors.slate950} />}
        onPress={handleDownload}
      />
    </BottomSheetModal>
  );
};

const styles = StyleSheet.create({
  metaCard: {
    flexDirection: "row",
    gap: 10,
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 10,
  },
  thumb: {
    width: 96,
    height: 60,
    borderRadius: radius.sm,
    backgroundColor: colors.slate800,
  },
  thumbPlaceholder: {
    alignItems: "center",
    justifyContent: "center",
  },
  mediaTitle: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: "600",
  },
  badgeLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  metaSub: {
    color: colors.textMuted,
    fontSize: 11,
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
  },
  chipTextActive: {
    color: colors.accentHover,
    fontWeight: "700",
  },
  formatList: {
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.inputBg,
    overflow: "hidden",
  },
  formatRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle,
  },
  formatRowSelected: {
    backgroundColor: colors.accentMuted,
  },
  fmtRes: {
    color: colors.textPrimary,
    fontSize: 12,
    fontWeight: "600",
  },
  fmtExt: {
    color: colors.textSecondary,
    fontSize: 10,
  },
  fmtCodec: {
    color: colors.textMuted,
    fontSize: 10,
    marginTop: 2,
  },
  fmtSize: {
    color: colors.textPrimary,
    fontSize: 11,
    fontVariant: ["tabular-nums"],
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
});
