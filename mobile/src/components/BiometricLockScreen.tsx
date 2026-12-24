import React, { useEffect } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Fingerprint, Lock } from "lucide-react-native";
import { colors } from "@shared/theme/tokens";
import { Button } from "./ui/Primitives";

interface BiometricLockScreenProps {
  label: string;
  error: string | null;
  onUnlock: () => Promise<boolean>;
}

export const BiometricLockScreen: React.FC<BiometricLockScreenProps> = ({
  label,
  error,
  onUnlock,
}) => {
  useEffect(() => {
    void onUnlock();
  }, [onUnlock]);

  return (
    <View style={styles.root}>
      <View style={styles.iconWrap}>
        <Lock size={34} color={colors.accent} />
      </View>
      <Text style={styles.title}>HyperDownload Locked</Text>
      <Text style={styles.subtitle}>
        Verify your identity with {label} or device passcode to continue.
      </Text>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Button
        variant="primary"
        size="lg"
        label={`Unlock with ${label}`}
        icon={<Fingerprint size={18} color={colors.slate950} />}
        onPress={() => void onUnlock()}
        style={{ minWidth: 240, marginTop: 8 }}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: colors.bg,
    alignItems: "center",
    justifyContent: "center",
    padding: 32,
    gap: 12,
    zIndex: 9990,
  },
  iconWrap: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: colors.accentMuted,
    borderWidth: 1,
    borderColor: colors.accentBorder,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 8,
  },
  title: {
    color: colors.textPrimary,
    fontSize: 22,
    fontWeight: "700",
  },
  subtitle: {
    color: colors.textSecondary,
    fontSize: 13,
    textAlign: "center",
    lineHeight: 20,
  },
  error: {
    color: colors.roseLight,
    fontSize: 12,
    textAlign: "center",
  },
});
