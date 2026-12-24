import React from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TextInputProps,
  View,
  ViewStyle,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { X } from "lucide-react-native";
import { colors, radius, spacing } from "@shared/theme/tokens";

export const ScreenContainer: React.FC<{
  children: React.ReactNode;
  edges?: ("top" | "bottom" | "left" | "right")[];
}> = ({ children, edges = ["top", "left", "right"] }) => (
  <SafeAreaView style={styles.screen} edges={edges}>
    {children}
  </SafeAreaView>
);

export const Card: React.FC<{
  children: React.ReactNode;
  style?: ViewStyle;
}> = ({ children, style }) => <View style={[styles.card, style]}>{children}</View>;

export const SectionHeader: React.FC<{
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
}> = ({ title, subtitle, right }) => (
  <View style={styles.sectionHeader}>
    <View style={{ flex: 1 }}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {subtitle ? <Text style={styles.sectionSubtitle}>{subtitle}</Text> : null}
    </View>
    {right}
  </View>
);

export type BadgeVariant =
  | "default"
  | "sky"
  | "emerald"
  | "amber"
  | "rose"
  | "purple";

export const Badge: React.FC<{
  label: string;
  variant?: BadgeVariant;
  icon?: React.ReactNode;
}> = ({ label, variant = "default", icon }) => {
  const palette: Record<
    BadgeVariant,
    { bg: string; border: string; text: string }
  > = {
    default: {
      bg: colors.slate800,
      border: colors.slate700,
      text: colors.textSecondary,
    },
    sky: {
      bg: colors.accentMuted,
      border: colors.accentBorder,
      text: colors.accentHover,
    },
    emerald: {
      bg: colors.emeraldMuted,
      border: colors.emeraldBorder,
      text: colors.emeraldLight,
    },
    amber: {
      bg: colors.amberMuted,
      border: colors.amberBorder,
      text: colors.amberLight,
    },
    rose: {
      bg: colors.roseMuted,
      border: colors.roseBorder,
      text: colors.roseLight,
    },
    purple: {
      bg: colors.purpleMuted,
      border: colors.purpleBorder,
      text: colors.purpleLight,
    },
  };
  const p = palette[variant];
  return (
    <View
      style={[
        styles.badge,
        { backgroundColor: p.bg, borderColor: p.border },
      ]}
    >
      {icon}
      <Text style={[styles.badgeText, { color: p.text }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
};

export type ButtonVariant =
  | "primary"
  | "secondary"
  | "outline"
  | "ghost"
  | "danger"
  | "success";

export const Button: React.FC<{
  label?: string;
  icon?: React.ReactNode;
  variant?: ButtonVariant;
  size?: "sm" | "md" | "lg";
  loading?: boolean;
  disabled?: boolean;
  style?: ViewStyle;
  onPress: () => void;
}> = ({
  label,
  icon,
  variant = "primary",
  size = "md",
  loading = false,
  disabled = false,
  style,
  onPress,
}) => {
  const palette: Record<
    ButtonVariant,
    { bg: string; border: string; text: string }
  > = {
    primary: {
      bg: colors.accent,
      border: colors.accent,
      text: colors.slate950,
    },
    secondary: {
      bg: colors.slate800,
      border: colors.slate700,
      text: colors.textPrimary,
    },
    outline: {
      bg: "transparent",
      border: colors.slate700,
      text: colors.textPrimary,
    },
    ghost: {
      bg: "transparent",
      border: "transparent",
      text: colors.textSecondary,
    },
    danger: {
      bg: colors.roseMuted,
      border: colors.roseBorder,
      text: colors.roseLight,
    },
    success: {
      bg: colors.emeraldMuted,
      border: colors.emeraldBorder,
      text: colors.emeraldLight,
    },
  };
  const p = palette[variant];
  const pad =
    size === "sm"
      ? { paddingVertical: 7, paddingHorizontal: 10, borderRadius: radius.sm }
      : size === "lg"
      ? { paddingVertical: 14, paddingHorizontal: 18, borderRadius: radius.lg }
      : { paddingVertical: 10, paddingHorizontal: 14, borderRadius: radius.md };

  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => [
        styles.button,
        pad,
        {
          backgroundColor: p.bg,
          borderColor: p.border,
          opacity: disabled || loading ? 0.5 : pressed ? 0.85 : 1,
        },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator size="small" color={p.text} />
      ) : (
        <>
          {icon}
          {label ? (
            <Text
              style={[
                styles.buttonText,
                {
                  color: p.text,
                  fontSize: size === "sm" ? 12 : size === "lg" ? 15 : 13,
                },
              ]}
            >
              {label}
            </Text>
          ) : null}
        </>
      )}
    </Pressable>
  );
};

export const StyledInput: React.FC<
  TextInputProps & { label?: string; helperText?: string; error?: string }
> = ({ label, helperText, error, style, ...props }) => (
  <View style={styles.inputGroup}>
    {label ? <Text style={styles.inputLabel}>{label}</Text> : null}
    <TextInput
      placeholderTextColor={colors.textMuted}
      style={[styles.input, error ? styles.inputError : undefined, style]}
      {...props}
    />
    {error ? (
      <Text style={styles.errorText}>{error}</Text>
    ) : helperText ? (
      <Text style={styles.helperText}>{helperText}</Text>
    ) : null}
  </View>
);

export const ProgressBar: React.FC<{
  percent: number;
  color?: string;
  height?: number;
}> = ({ percent, color = colors.accent, height = 6 }) => {
  const clamped = Math.min(100, Math.max(0, Number.isFinite(percent) ? percent : 0));
  return (
    <View style={[styles.progressTrack, { height }]}>
      <View
        style={[
          styles.progressFill,
          { width: `${clamped}%`, backgroundColor: color },
        ]}
      />
    </View>
  );
};

export const EmptyState: React.FC<{
  icon: React.ReactNode;
  title: string;
  subtitle?: string;
}> = ({ icon, title, subtitle }) => (
  <View style={styles.emptyState}>
    {icon}
    <Text style={styles.emptyTitle}>{title}</Text>
    {subtitle ? <Text style={styles.emptySubtitle}>{subtitle}</Text> : null}
  </View>
);

export const SwitchRow: React.FC<{
  label: string;
  description?: string;
  value: boolean;
  onValueChange: (val: boolean) => void;
  disabled?: boolean;
}> = ({ label, description, value, onValueChange, disabled }) => (
  <View style={styles.switchRow}>
    <View style={{ flex: 1, paddingRight: 12 }}>
      <Text style={styles.switchLabel}>{label}</Text>
      {description ? <Text style={styles.switchDesc}>{description}</Text> : null}
    </View>
    <Switch
      value={value}
      onValueChange={onValueChange}
      disabled={disabled}
      trackColor={{ false: colors.slate800, true: colors.accent }}
      thumbColor={colors.white}
    />
  </View>
);

export const BottomSheetModal: React.FC<{
  visible: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
}> = ({ visible, title, subtitle, onClose, children }) => (
  <Modal
    visible={visible}
    animationType="slide"
    transparent
    onRequestClose={onClose}
  >
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      style={styles.modalBackdrop}
    >
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
      <View style={styles.modalSheet}>
        <View style={styles.modalHandle} />
        <View style={styles.modalHeader}>
          <View style={{ flex: 1, paddingRight: 8 }}>
            <Text style={styles.modalTitle}>{title}</Text>
            {subtitle ? <Text style={styles.modalSubtitle}>{subtitle}</Text> : null}
          </View>
          <Pressable onPress={onClose} style={styles.modalClose}>
            <X size={20} color={colors.textSecondary} />
          </Pressable>
        </View>
        <ScrollView
          contentContainerStyle={styles.modalBody}
          keyboardShouldPersistTaps="handled"
        >
          {children}
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  </Modal>
);

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  card: {
    backgroundColor: colors.card,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  sectionTitle: {
    color: colors.textPrimary,
    fontSize: 15,
    fontWeight: "700",
  },
  sectionSubtitle: {
    color: colors.textSecondary,
    fontSize: 12,
    marginTop: 2,
  },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.full,
    borderWidth: 1,
    alignSelf: "flex-start",
  },
  badgeText: {
    fontSize: 10,
    fontWeight: "600",
  },
  button: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderWidth: 1,
  },
  buttonText: {
    fontWeight: "600",
  },
  inputGroup: {
    gap: 6,
  },
  inputLabel: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "600",
  },
  input: {
    backgroundColor: colors.inputBg,
    borderWidth: 1,
    borderColor: colors.slate700,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.textPrimary,
    fontSize: 14,
  },
  inputError: {
    borderColor: colors.rose,
  },
  errorText: {
    color: colors.roseLight,
    fontSize: 11,
  },
  helperText: {
    color: colors.textMuted,
    fontSize: 11,
  },
  progressTrack: {
    width: "100%",
    borderRadius: radius.full,
    backgroundColor: colors.slate800,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: radius.full,
  },
  emptyState: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 40,
    paddingHorizontal: 24,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colors.slate800,
    borderRadius: radius.xl,
    gap: 8,
  },
  emptyTitle: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: "600",
  },
  emptySubtitle: {
    color: colors.textMuted,
    fontSize: 12,
    textAlign: "center",
  },
  switchRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 8,
  },
  switchLabel: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: "500",
  },
  switchDesc: {
    color: colors.textSecondary,
    fontSize: 11,
    marginTop: 2,
  },
  modalBackdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0,0,0,0.72)",
  },
  modalSheet: {
    backgroundColor: colors.modal,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    borderColor: colors.border,
    maxHeight: "90%",
    paddingBottom: Platform.OS === "ios" ? 28 : 16,
  },
  modalHandle: {
    width: 42,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.slate700,
    alignSelf: "center",
    marginTop: 10,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  modalTitle: {
    color: colors.textPrimary,
    fontSize: 16,
    fontWeight: "700",
  },
  modalSubtitle: {
    color: colors.textSecondary,
    fontSize: 12,
    marginTop: 2,
  },
  modalClose: {
    padding: 6,
    borderRadius: radius.md,
    backgroundColor: colors.slate800,
  },
  modalBody: {
    padding: spacing.xl,
    gap: spacing.md,
  },
});
