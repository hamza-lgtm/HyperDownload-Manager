import React, { useState } from "react";
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  ArrowDown,
  ArrowUp,
  Layers,
  Play,
  Plus,
  Square,
  Trash2,
} from "lucide-react-native";
import type { QueueConfig } from "@shared/types";
import { colors, radius, spacing } from "@shared/theme/tokens";
import { formatBytes } from "@shared/utils/formatters";
import { useDownloads } from "../context/DownloadsContext";
import { mobileApi } from "../services/mobileApi";
import { Badge, Button, Card, ScreenContainer, SectionHeader, StyledInput } from "../components/ui/Primitives";

export const QueuesScreen: React.FC = () => {
  const { queues, downloads, refreshing, refreshAll, pushToast } = useDownloads();
  const [selectedQueueId, setSelectedQueueId] = useState(queues[0]?.id || "main");
  const [newName, setNewName] = useState("");
  const [newMaxConc, setNewMaxConc] = useState("2");
  const [creating, setCreating] = useState(false);

  const activeQueue =
    queues.find((q) => q.id === selectedQueueId) || queues[0] || null;
  const queueItems = downloads
    .filter((d) => d.queue_id === (activeQueue?.id || "main"))
    .sort((a, b) => a.queue_order - b.queue_order);

  const handleCreate = async () => {
    if (!newName.trim()) return;
    setCreating(true);
    try {
      const created = await mobileApi.createQueue({
        name: newName.trim(),
        max_concurrent: Math.max(1, Math.min(16, Number(newMaxConc) || 2)),
        is_active: true,
      });
      setNewName("");
      setSelectedQueueId(created.id);
      await refreshAll();
      pushToast("Queue Created", created.name, "success");
    } catch (err) {
      pushToast("Error", err instanceof Error ? err.message : "Failed", "error");
    } finally {
      setCreating(false);
    }
  };

  const handleToggle = async (q: QueueConfig) => {
    try {
      if (q.is_active) {
        await mobileApi.stopQueue(q.id);
        pushToast("Queue Stopped", q.name, "info");
      } else {
        await mobileApi.startQueue(q.id);
        pushToast("Queue Started", q.name, "success");
      }
      await refreshAll();
    } catch (err) {
      pushToast("Error", err instanceof Error ? err.message : "Failed", "error");
    }
  };

  const handleMove = async (index: number, delta: -1 | 1) => {
    if (!activeQueue) return;
    const target = index + delta;
    if (target < 0 || target >= queueItems.length) return;
    const ids = queueItems.map((i) => i.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(target, 0, moved);
    try {
      await mobileApi.reorderQueue(activeQueue.id, ids);
      await refreshAll();
    } catch (err) {
      pushToast("Error", err instanceof Error ? err.message : "Reorder failed", "error");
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
        <Text style={styles.title}>Download Queues</Text>
        <Text style={styles.subtitle}>
          Manage concurrency limits and reorder queued transfers.
        </Text>

        <Card style={{ gap: 10 }}>
          <SectionHeader title="Create New Queue" />
          <View style={styles.createRow}>
            <View style={{ flex: 1 }}>
              <StyledInput
                value={newName}
                onChangeText={setNewName}
                placeholder="Queue name..."
              />
            </View>
            <View style={{ width: 72 }}>
              <StyledInput
                value={newMaxConc}
                onChangeText={setNewMaxConc}
                keyboardType="number-pad"
                placeholder="2"
              />
            </View>
          </View>
          <Button
            variant="primary"
            label="Create Queue"
            loading={creating}
            icon={<Plus size={15} color={colors.slate950} />}
            onPress={handleCreate}
          />
        </Card>

        <View style={{ gap: 10 }}>
          {queues.map((q) => {
            const count = downloads.filter((d) => d.queue_id === q.id).length;
            const selected = activeQueue?.id === q.id;
            return (
              <Pressable
                key={q.id}
                onPress={() => setSelectedQueueId(q.id)}
                style={[styles.queueCard, selected && styles.queueCardSelected]}
              >
                <View style={styles.qHeader}>
                  <View style={styles.qTitleRow}>
                    <Layers size={16} color={colors.accentHover} />
                    <Text style={styles.qName}>{q.name}</Text>
                  </View>
                  <Badge
                    label={q.is_active ? "Active" : "Stopped"}
                    variant={q.is_active ? "emerald" : "amber"}
                  />
                </View>
                <Text style={styles.qMeta}>
                  Max concurrent: {q.max_concurrent} • {count} item(s)
                </Text>
                <View style={styles.qActions}>
                  <Button
                    size="sm"
                    variant={q.is_active ? "outline" : "primary"}
                    label={q.is_active ? "Stop Queue" : "Start Queue"}
                    icon={
                      q.is_active ? (
                        <Square size={12} color={colors.textPrimary} />
                      ) : (
                        <Play size={12} color={colors.slate950} />
                      )
                    }
                    onPress={() => void handleToggle(q)}
                  />
                  {q.id !== "main" && (
                    <Button
                      size="sm"
                      variant="danger"
                      icon={<Trash2 size={13} color={colors.roseLight} />}
                      onPress={async () => {
                        await mobileApi.deleteQueue(q.id);
                        setSelectedQueueId("main");
                        await refreshAll();
                      }}
                    />
                  )}
                </View>
              </Pressable>
            );
          })}
        </View>

        {activeQueue && (
          <Card style={{ gap: 10 }}>
            <SectionHeader
              title={`${activeQueue.name} — Order`}
              subtitle={`Up to ${activeQueue.max_concurrent} simultaneous download(s)`}
            />
            {queueItems.length === 0 ? (
              <Text style={styles.emptyText}>
                No downloads assigned to this queue yet.
              </Text>
            ) : (
              queueItems.map((item, idx) => (
                <View key={item.id} style={styles.orderRow}>
                  <Text style={styles.orderNum}>#{idx + 1}</Text>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.itemName} numberOfLines={1}>
                      {item.filename}
                    </Text>
                    <Text style={styles.itemMeta}>
                      {formatBytes(item.downloaded_size)} / {formatBytes(item.total_size)} •{" "}
                      {item.status}
                    </Text>
                  </View>
                  <Pressable
                    onPress={() => void handleMove(idx, -1)}
                    disabled={idx === 0}
                    style={[styles.iconBtn, idx === 0 && { opacity: 0.3 }]}
                  >
                    <ArrowUp size={15} color={colors.textPrimary} />
                  </Pressable>
                  <Pressable
                    onPress={() => void handleMove(idx, 1)}
                    disabled={idx === queueItems.length - 1}
                    style={[
                      styles.iconBtn,
                      idx === queueItems.length - 1 && { opacity: 0.3 },
                    ]}
                  >
                    <ArrowDown size={15} color={colors.textPrimary} />
                  </Pressable>
                </View>
              ))
            )}
          </Card>
        )}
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
  title: {
    color: colors.textPrimary,
    fontSize: 22,
    fontWeight: "800",
  },
  subtitle: {
    color: colors.textSecondary,
    fontSize: 12,
    marginTop: -10,
  },
  createRow: {
    flexDirection: "row",
    gap: 8,
  },
  queueCard: {
    backgroundColor: colors.card,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: 8,
  },
  queueCardSelected: {
    borderColor: colors.accent,
    backgroundColor: colors.accentMuted,
  },
  qHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  qTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  qName: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: "700",
  },
  qMeta: {
    color: colors.textSecondary,
    fontSize: 12,
  },
  qActions: {
    flexDirection: "row",
    gap: 8,
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle,
  },
  emptyText: {
    color: colors.textMuted,
    fontSize: 12,
    textAlign: "center",
    paddingVertical: 16,
  },
  orderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle,
  },
  orderNum: {
    color: colors.textMuted,
    fontSize: 11,
    width: 26,
    textAlign: "center",
    fontVariant: ["tabular-nums"],
  },
  itemName: {
    color: colors.textPrimary,
    fontSize: 12,
    fontWeight: "600",
  },
  itemMeta: {
    color: colors.textMuted,
    fontSize: 10,
    marginTop: 2,
  },
  iconBtn: {
    padding: 6,
    borderRadius: radius.sm,
    backgroundColor: colors.slate800,
  },
});
