import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { Cpu, Magnet, Zap } from "lucide-react-native";
import { colors, radius, spacing } from "@shared/theme/tokens";
import { formatSpeed } from "@shared/utils/formatters";
import { Badge, Card } from "./ui/Primitives";

interface SpeedChartProps {
  speedHistory: number[];
  currentSpeed: number;
  ffmpegAvailable?: boolean;
  bittorrentAvailable?: boolean;
}

export const SpeedChart: React.FC<SpeedChartProps> = ({
  speedHistory,
  currentSpeed,
  ffmpegAvailable,
  bittorrentAvailable,
}) => {
  const maxVal = Math.max(...speedHistory, 1024 * 100);

  return (
    <Card style={styles.card}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <View style={styles.titleRow}>
            <Zap size={15} color={colors.accentHover} />
            <Text style={styles.title}>Live Bandwidth</Text>
          </View>
          <Text style={styles.subtitle}>30-second window • Peak {formatSpeed(maxVal)}</Text>
        </View>
        <Text style={styles.currentSpeed}>{formatSpeed(currentSpeed)}</Text>
      </View>

      <View style={styles.badges}>
        <Badge
          label={ffmpegAvailable ? "FFmpeg Ready" : "yt-dlp Direct"}
          variant={ffmpegAvailable ? "emerald" : "amber"}
          icon={
            <Cpu
              size={10}
              color={ffmpegAvailable ? colors.emeraldLight : colors.amberLight}
            />
          }
        />
        {bittorrentAvailable ? (
          <Badge
            label="BitTorrent Ready"
            variant="purple"
            icon={<Magnet size={10} color={colors.purpleLight} />}
          />
        ) : null}
      </View>

      <View style={styles.chart}>
        {speedHistory.map((spd, idx) => {
          const pct = Math.max(4, Math.min(100, (spd / maxVal) * 100));
          return (
            <View key={idx} style={styles.barTrack}>
              <View style={[styles.barFill, { height: `${pct}%` }]} />
            </View>
          );
        })}
      </View>
    </Card>
  );
};

const styles = StyleSheet.create({
  card: {
    gap: 10,
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 8,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  title: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: "700",
  },
  subtitle: {
    color: colors.textMuted,
    fontSize: 11,
    marginTop: 2,
  },
  currentSpeed: {
    color: colors.accentHover,
    fontSize: 18,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  badges: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  chart: {
    height: 108,
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 3,
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle,
  },
  barTrack: {
    flex: 1,
    height: "100%",
    justifyContent: "flex-end",
    backgroundColor: "rgba(15, 23, 42, 0.7)",
    borderTopLeftRadius: 3,
    borderTopRightRadius: 3,
    overflow: "hidden",
  },
  barFill: {
    width: "100%",
    backgroundColor: colors.accent,
    borderTopLeftRadius: 3,
    borderTopRightRadius: 3,
  },
});
