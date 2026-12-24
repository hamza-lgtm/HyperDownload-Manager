import React, { useState } from "react";
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { CalendarClock, Plus, Power, Trash2 } from "lucide-react-native";
import { colors, radius, spacing } from "@shared/theme/tokens";
import { useDownloads } from "../context/DownloadsContext";
import { mobileApi } from "../services/mobileApi";
import { Badge, Button, Card, ScreenContainer, SectionHeader, StyledInput } from "../components/ui/Primitives";

const WEEKDAYS = [
  { id: 0, label: "Mon" },
  { id: 1, label: "Tue" },
  { id: 2, label: "Wed" },
  { id: 3, label: "Thu" },
  { id: 4, label: "Fri" },
  { id: 5, label: "Sat" },
  { id: 6, label: "Sun" },
];

export const SchedulerScreen: React.FC = () => {
  const { schedules, queues, downloads, refreshing, refreshAll, pushToast } =
    useDownloads();
  const [name, setName] = useState("");
  const [targetType, setTargetType] = useState<"queue" | "download">("queue");
  const [targetId, setTargetId] = useState(queues[0]?.id || "main");
  const [startTime, setStartTime] = useState("01:00");
  const [stopTime, setStopTime] = useState("06:00");
  const [oneTimeDate, setOneTimeDate] = useState("");
  const [daysOfWeek, setDaysOfWeek] = useState<number[]>([0, 1, 2, 3, 4, 5, 6]);
  const [postAction, setPostAction] = useState<"none" | "pause_all" | "exit_app">(
    "none"
  );
  const [saving, setSaving] = useState(false);

  const toggleDay = (d: number) => {
    setDaysOfWeek((prev) =>
      prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort()
    );
  };

  const handleCreate = async () => {
    setSaving(true);
    try {
      await mobileApi.createSchedule({
        name: name.trim() || "Scheduled Download Window",
        target_type: targetType,
        target_id: targetId,
        start_time: startTime.trim() || "01:00",
        stop_time: stopTime.trim() || null,
        days_of_week: oneTimeDate.trim() ? [] : daysOfWeek,
        one_time_date: oneTimeDate.trim() || null,
        enabled: true,
        post_action: postAction,
      });
      setName("");
      await refreshAll();
      pushToast("Schedule Created", `Window starts at ${startTime}`, "success");
    } catch (err) {
      pushToast("Error", err instanceof Error ? err.message : "Failed", "error");
    } finally {
      setSaving(false);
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
        <Text style={styles.title}>Scheduler</Text>
        <Text style={styles.subtitle}>
          Automate off-peak queues or one-time download windows.
        </Text>

        <Card style={{ gap: 12 }}>
          <View style={styles.cardHeader}>
            <CalendarClock size={16} color={colors.accentHover} />
            <Text style={styles.cardTitle}>New Scheduled Task</Text>
          </View>

          <StyledInput
            label="Task Name"
            value={name}
            onChangeText={setName}
            placeholder="e.g. Off-Peak Night Queue"
          />

          <View style={styles.row}>
            {(["queue", "download"] as const).map((t) => {
              const active = targetType === t;
              return (
                <Pressable
                  key={t}
                  onPress={() => {
                    setTargetType(t);
                    setTargetId(
                      t === "queue" ? queues[0]?.id || "main" : downloads[0]?.id || ""
                    );
                  }}
                  style={[styles.pill, { flex: 1 }, active && styles.pillActive]}
                >
                  <Text style={[styles.pillText, active && styles.pillTextActive]}>
                    {t === "queue" ? "Target: Queue" : "Target: Download"}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <View style={styles.row}>
              {(targetType === "queue" ? queues : downloads.slice(0, 12)).map((item) => {
                const label = "filename" in item ? item.filename : item.name;
                const active = targetId === item.id;
                return (
                  <Pressable
                    key={item.id}
                    onPress={() => setTargetId(item.id)}
                    style={[styles.pill, active && styles.pillActive]}
                  >
                    <Text
                      style={[styles.pillText, active && styles.pillTextActive]}
                      numberOfLines={1}
                    >
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </ScrollView>

          <View style={styles.row}>
            <View style={{ flex: 1 }}>
              <StyledInput
                label="Start (HH:MM)"
                value={startTime}
                onChangeText={setStartTime}
                placeholder="01:00"
              />
            </View>
            <View style={{ flex: 1 }}>
              <StyledInput
                label="Stop (HH:MM)"
                value={stopTime}
                onChangeText={setStopTime}
                placeholder="06:00"
              />
            </View>
          </View>

          <StyledInput
            label="One-Time Date (YYYY-MM-DD, optional)"
            value={oneTimeDate}
            onChangeText={setOneTimeDate}
            placeholder="Leave empty for recurring weekdays"
          />

          {!oneTimeDate.trim() && (
            <View style={{ gap: 6 }}>
              <Text style={styles.label}>Recurring Days</Text>
              <View style={styles.daysRow}>
                {WEEKDAYS.map((day) => {
                  const active = daysOfWeek.includes(day.id);
                  return (
                    <Pressable
                      key={day.id}
                      onPress={() => toggleDay(day.id)}
                      style={[styles.dayBtn, active && styles.dayBtnActive]}
                    >
                      <Text
                        style={[styles.dayText, active && styles.dayTextActive]}
                      >
                        {day.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          )}

          <View style={{ gap: 6 }}>
            <Text style={styles.label}>Post-Window Action</Text>
            <View style={styles.row}>
              {(
                [
                  { id: "none", label: "Keep Running" },
                  { id: "pause_all", label: "Pause All" },
                  { id: "exit_app", label: "Exit Host" },
                ] as const
              ).map((opt) => {
                const active = postAction === opt.id;
                return (
                  <Pressable
                    key={opt.id}
                    onPress={() => setPostAction(opt.id)}
                    style={[styles.pill, { flex: 1 }, active && styles.pillActive]}
                  >
                    <Text
                      style={[styles.pillText, active && styles.pillTextActive]}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <Button
            variant="primary"
            label="Save Schedule"
            loading={saving}
            icon={<Plus size={15} color={colors.slate950} />}
            onPress={handleCreate}
          />
        </Card>

        <Card style={{ gap: 10 }}>
          <SectionHeader title={`Configured Schedules (${schedules.length})`} />
          {schedules.length === 0 ? (
            <Text style={styles.emptyText}>No scheduled tasks configured yet.</Text>
          ) : (
            schedules.map((s) => (
              <View key={s.id} style={styles.schedItem}>
                <View style={{ flex: 1, gap: 4 }}>
                  <View style={styles.schedTop}>
                    <Text style={styles.schedName}>{s.name}</Text>
                    <Badge
                      label={s.enabled ? "Enabled" : "Disabled"}
                      variant={s.enabled ? "emerald" : "default"}
                    />
                  </View>
                  <Text style={styles.schedMeta}>
                    {s.start_time}
                    {s.stop_time ? ` → ${s.stop_time}` : ""} • {s.target_type}:{" "}
                    {s.target_id}
                  </Text>
                  <Text style={styles.schedMeta}>
                    {s.one_time_date
                      ? `Date: ${s.one_time_date}`
                      : s.days_of_week.length === 7
                      ? "Every day"
                      : s.days_of_week
                          .map((d) => WEEKDAYS.find((w) => w.id === d)?.label)
                          .join(", ")}
                  </Text>
                </View>
                <View style={styles.schedBtns}>
                  <Button
                    size="sm"
                    variant="outline"
                    icon={<Power size={14} color={colors.textPrimary} />}
                    onPress={async () => {
                      await mobileApi.updateSchedule(s.id, { enabled: !s.enabled });
                      await refreshAll();
                    }}
                  />
                  <Button
                    size="sm"
                    variant="danger"
                    icon={<Trash2 size={14} color={colors.roseLight} />}
                    onPress={async () => {
                      await mobileApi.deleteSchedule(s.id);
                      await refreshAll();
                    }}
                  />
                </View>
              </View>
            ))
          )}
        </Card>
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
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  cardTitle: {
    color: colors.textPrimary,
    fontSize: 15,
    fontWeight: "700",
  },
  label: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "600",
  },
  row: {
    flexDirection: "row",
    gap: 8,
  },
  pill: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.slate700,
    backgroundColor: colors.inputBg,
    alignItems: "center",
    maxWidth: 180,
  },
  pillActive: {
    backgroundColor: colors.accentMuted,
    borderColor: colors.accent,
  },
  pillText: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "600",
  },
  pillTextActive: {
    color: colors.accentHover,
  },
  daysRow: {
    flexDirection: "row",
    gap: 4,
  },
  dayBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.slate700,
    backgroundColor: colors.inputBg,
    alignItems: "center",
  },
  dayBtnActive: {
    backgroundColor: colors.accentMuted,
    borderColor: colors.accent,
  },
  dayText: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: "600",
  },
  dayTextActive: {
    color: colors.accentHover,
  },
  emptyText: {
    color: colors.textMuted,
    fontSize: 12,
    textAlign: "center",
    paddingVertical: 14,
  },
  schedItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    borderRadius: radius.md,
    backgroundColor: colors.inputBg,
    borderWidth: 1,
    borderColor: colors.border,
  },
  schedTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  schedName: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: "600",
  },
  schedMeta: {
    color: colors.textMuted,
    fontSize: 11,
  },
  schedBtns: {
    flexDirection: "row",
    gap: 6,
  },
});
