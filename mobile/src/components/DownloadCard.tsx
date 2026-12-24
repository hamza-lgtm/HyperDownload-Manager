import React, { useState } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import {
  ChevronDown,
  ChevronRight,
  Film,
  Link2,
  Magnet,
  Pause,
  Play,
  RotateCcw,
  Share2,
  ShieldCheck,
  Trash2,
} from "lucide-react-native";
import type { DownloadItem } from "@shared/types";
import { colors, radius, spacing } from "@shared/theme/tokens";
import { formatBytes, formatEta, formatSpeed } from "@shared/utils/formatters";
import { Badge, BadgeVariant, Button, ProgressBar } from "./ui/Primitives";

interface DownloadCardProps {
  item: DownloadItem;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onRetry: (id: string) => void;
  onDelete: (id: string, deleteFile: boolean) => void;
  onRefreshExpiredUrl: (item: DownloadItem) => void;
  onSaveAndShare?: (item: DownloadItem) => void;
}

export const DownloadCard: React.FC<DownloadCardProps> = ({
  item,
  onPause,
  onResume,
  onRetry,
  onDelete,
  onRefreshExpiredUrl,
  onSaveAndShare,
}) => {
  const [expanded, setExpanded] = useState(false);

  const isTorrent =
    item.mime_type === "application/x-bittorrent" ||
    item.url.toLowerCase().startsWith("magnet:?");

  const statusMeta = (): { label: string; variant: BadgeVariant; barColor: string } => {
    switch (item.status) {
      case "downloading":
        return { label: "Downloading", variant: "sky", barColor: colors.accent };
      case "probing":
        return {
          label: isTorrent ? "Metadata..." : "Probing...",
          variant: "sky",
          barColor: colors.accent,
        };
      case "assembling":
        return { label: "Assembling", variant: "purple", barColor: colors.purple };
      case "completed":
        return { label: "Completed", variant: "emerald", barColor: colors.emerald };
      case "paused":
        return { label: "Paused", variant: "amber", barColor: colors.amber };
      case "queued":
        return { label: "Queued", variant: "default", barColor: colors.slate700 };
      case "scheduled":
        return { label: "Scheduled", variant: "purple", barColor: colors.purple };
      case "expired_url":
        return { label: "Link Expired", variant: "rose", barColor: colors.rose };
      case "failed":
        return { label: "Failed", variant: "rose", barColor: colors.rose };
      default:
        return { label: item.status, variant: "default", barColor: colors.slate700 };
    }
  };

  const st = statusMeta();

  const confirmDelete = () => {
    Alert.alert("Remove Download", `Remove "${item.filename}"?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "List Only",
        onPress: () => onDelete(item.id, false),
      },
      {
        text: "Delete File",
        style: "destructive",
        onPress: () => onDelete(item.id, true),
      },
    ]);
  };

  return (
    <View style={styles.card}>
      <Pressable
        onPress={() => setExpanded((prev) => !prev)}
        style={styles.headerRow}
      >
        <View style={styles.expandIcon}>
          {expanded ? (
            <ChevronDown size={16} color={colors.textSecondary} />
          ) : (
            <ChevronRight size={16} color={colors.textSecondary} />
          )}
        </View>
        <View style={{ flex: 1 }}>
          <View style={styles.titleRow}>
            {isTorrent ? (
              <Magnet size={14} color={colors.amberLight} />
            ) : item.is_media ? (
              <Film size={14} color={colors.purpleLight} />
            ) : null}
            <Text style={styles.filename} numberOfLines={1}>
              {item.filename}
            </Text>
          </View>
          <View style={styles.metaRow}>
            <Text style={styles.metaPill}>{item.category}</Text>
            <Text style={styles.metaText}>
              {isTorrent ? `${item.connections} peers` : `${item.connections} conn`}
            </Text>
            {item.supports_range && !isTorrent ? (
              <Text style={[styles.metaText, { color: colors.accentHover }]}>
                Range
              </Text>
            ) : null}
            {item.checksum_sha256 && item.status === "completed" ? (
              <View style={styles.shaBadge}>
                <ShieldCheck size={11} color={colors.emeraldLight} />
                <Text style={styles.shaText}>SHA-256</Text>
              </View>
            ) : null}
          </View>
        </View>
        <Badge label={st.label} variant={st.variant} />
      </Pressable>

      <View style={styles.progressSection}>
        <View style={styles.progressStatsRow}>
          <Text style={styles.monoText}>
            {item.progress.toFixed(1)}% • {formatBytes(item.downloaded_size)}
            {item.total_size > 0 ? ` / ${formatBytes(item.total_size)}` : ""}
          </Text>
          {item.status === "downloading" ? (
            <Text style={styles.speedText}>
              {formatSpeed(item.speed)} • {formatEta(item.eta)}
            </Text>
          ) : null}
        </View>
        <ProgressBar percent={item.progress} color={st.barColor} height={7} />
      </View>

      {item.error_message ? (
        <Text style={styles.errorBanner} numberOfLines={2}>
          {item.error_message}
        </Text>
      ) : null}

      <View style={styles.actionsRow}>
        {(item.status === "downloading" || item.status === "probing") && (
          <Button
            size="sm"
            variant="outline"
            label="Pause"
            icon={<Pause size={13} color={colors.amberLight} />}
            onPress={() => onPause(item.id)}
          />
        )}
        {(item.status === "paused" ||
          item.status === "queued" ||
          item.status === "scheduled") && (
          <Button
            size="sm"
            variant="outline"
            label="Resume"
            icon={<Play size={13} color={colors.emeraldLight} />}
            onPress={() => onResume(item.id)}
          />
        )}
        {item.status === "failed" && (
          <Button
            size="sm"
            variant="outline"
            label="Retry"
            icon={<RotateCcw size={13} color={colors.accentHover} />}
            onPress={() => onRetry(item.id)}
          />
        )}
        {item.status === "expired_url" && (
          <Button
            size="sm"
            variant="outline"
            label="Refresh URL"
            icon={<Link2 size={13} color={colors.amberLight} />}
            onPress={() => onRefreshExpiredUrl(item)}
          />
        )}
        {item.status === "completed" && onSaveAndShare && (
          <Button
            size="sm"
            variant="secondary"
            label="Save & Share"
            icon={<Share2 size={13} color={colors.accentHover} />}
            onPress={() => onSaveAndShare(item)}
          />
        )}
        <View style={{ flex: 1 }} />
        <Button
          size="sm"
          variant="ghost"
          icon={<Trash2 size={15} color={colors.roseLight} />}
          onPress={confirmDelete}
        />
      </View>

      {expanded && (
        <View style={styles.segmentBox}>
          <Text style={styles.segmentTitle}>
            Multi-Connection Segments ({item.segments.length})
          </Text>
          {item.destination ? (
            <Text style={styles.destText} numberOfLines={2}>
              {item.destination}
            </Text>
          ) : null}

          {item.segments.length > 0 && item.total_size > 0 && (
            <View style={styles.combinedMap}>
              {item.segments.map((seg) => {
                const widthPct = Math.max(2, (seg.total_bytes / item.total_size) * 100);
                const fillPct =
                  seg.total_bytes > 0
                    ? Math.min(100, (seg.downloaded_bytes / seg.total_bytes) * 100)
                    : 0;
                const fillColor =
                  seg.status === "completed"
                    ? colors.emerald
                    : seg.status === "downloading"
                    ? colors.accentHover
                    : colors.amber;
                return (
                  <View
                    key={seg.index}
                    style={[styles.mapSlice, { width: `${widthPct}%` }]}
                  >
                    <View
                      style={{
                        height: "100%",
                        width: `${fillPct}%`,
                        backgroundColor: fillColor,
                      }}
                    />
                  </View>
                );
              })}
            </View>
          )}

          {item.segments.length > 0 ? (
            <View style={styles.segmentGrid}>
              {item.segments.map((seg) => {
                const pct =
                  seg.total_bytes > 0
                    ? Math.min(100, (seg.downloaded_bytes / seg.total_bytes) * 100)
                    : item.status === "completed"
                    ? 100
                    : 0;
                return (
                  <View key={seg.index} style={styles.segCard}>
                    <View style={styles.segCardHeader}>
                      <Text style={styles.segLabel}>Conn #{seg.index + 1}</Text>
                      <Text style={styles.segSpeed}>
                        {seg.status === "downloading"
                          ? formatSpeed(seg.speed)
                          : seg.status}
                      </Text>
                    </View>
                    <ProgressBar
                      percent={pct}
                      color={
                        seg.status === "completed" ? colors.emerald : colors.accent
                      }
                      height={4}
                    />
                    <Text style={styles.segBytes}>
                      {formatBytes(seg.downloaded_bytes)} /{" "}
                      {seg.total_bytes > 0 ? formatBytes(seg.total_bytes) : "Stream"}
                    </Text>
                  </View>
                );
              })}
            </View>
          ) : (
            <Text style={styles.metaText}>
              Segments will initialize when probing starts.
            </Text>
          )}
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.card,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: 10,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  expandIcon: {
    width: 22,
    alignItems: "center",
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  filename: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: "600",
    flex: 1,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 4,
  },
  metaPill: {
    backgroundColor: colors.slate800,
    color: colors.textSecondary,
    fontSize: 10,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 4,
    overflow: "hidden",
  },
  metaText: {
    color: colors.textMuted,
    fontSize: 11,
  },
  shaBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  shaText: {
    color: colors.emeraldLight,
    fontSize: 10,
    fontWeight: "600",
  },
  progressSection: {
    gap: 6,
  },
  progressStatsRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  monoText: {
    color: colors.textSecondary,
    fontSize: 11,
    fontVariant: ["tabular-nums"],
  },
  speedText: {
    color: colors.accentHover,
    fontSize: 11,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  errorBanner: {
    color: colors.roseLight,
    fontSize: 11,
    backgroundColor: colors.roseMuted,
    borderRadius: radius.sm,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  actionsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  segmentBox: {
    marginTop: 4,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: 8,
  },
  segmentTitle: {
    color: colors.textPrimary,
    fontSize: 12,
    fontWeight: "600",
  },
  destText: {
    color: colors.textMuted,
    fontSize: 10,
  },
  combinedMap: {
    height: 10,
    borderRadius: 6,
    backgroundColor: colors.modal,
    borderWidth: 1,
    borderColor: colors.border,
    flexDirection: "row",
    overflow: "hidden",
    padding: 1,
    gap: 1,
  },
  mapSlice: {
    height: "100%",
    backgroundColor: colors.slate800,
    overflow: "hidden",
  },
  segmentGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  segCard: {
    width: "48%",
    backgroundColor: colors.modal,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: 8,
    gap: 4,
  },
  segCardHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  segLabel: {
    color: colors.textPrimary,
    fontSize: 11,
    fontWeight: "600",
  },
  segSpeed: {
    color: colors.accentHover,
    fontSize: 10,
  },
  segBytes: {
    color: colors.textMuted,
    fontSize: 10,
  },
});
