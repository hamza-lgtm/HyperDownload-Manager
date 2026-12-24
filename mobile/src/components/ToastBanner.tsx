import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react-native";
import type { ToastNotification } from "@shared/types";
import { colors, radius } from "@shared/theme/tokens";

export const ToastBanner: React.FC<{
  toasts: ToastNotification[];
  onDismiss: (id: string) => void;
}> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;

  const latest = toasts[toasts.length - 1];
  const borderColor =
    latest.variant === "success"
      ? colors.emeraldBorder
      : latest.variant === "warning"
      ? colors.amberBorder
      : latest.variant === "error"
      ? colors.roseBorder
      : colors.border;

  const renderIcon = () => {
    switch (latest.variant) {
      case "success":
        return <CheckCircle2 size={18} color={colors.emeraldLight} />;
      case "warning":
        return <AlertTriangle size={18} color={colors.amberLight} />;
      case "error":
        return <XCircle size={18} color={colors.roseLight} />;
      default:
        return <Info size={18} color={colors.accentHover} />;
    }
  };

  return (
    <View style={[styles.container, { borderColor }]} pointerEvents="box-none">
      {renderIcon()}
      <View style={{ flex: 1 }}>
        <Text style={styles.title}>{latest.title}</Text>
        <Text style={styles.message} numberOfLines={2}>
          {latest.message}
        </Text>
      </View>
      <Pressable onPress={() => onDismiss(latest.id)} style={{ padding: 4 }}>
        <X size={16} color={colors.textSecondary} />
      </Pressable>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    position: "absolute",
    top: 52,
    left: 16,
    right: 16,
    zIndex: 900,
    backgroundColor: colors.modal,
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    shadowColor: "#000",
    shadowOpacity: 0.4,
    shadowRadius: 12,
    elevation: 8,
  },
  title: {
    color: colors.textPrimary,
    fontSize: 12,
    fontWeight: "700",
  },
  message: {
    color: colors.textSecondary,
    fontSize: 11,
    marginTop: 1,
  },
});
