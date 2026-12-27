import { Pressable, StyleSheet, Text, View } from "react-native";

import { useTheme } from "@/theme";

type FaceProps = { label: string; enabled: boolean; busy: boolean; onPress: () => void };

export function ButtonFace({ label, enabled, busy, onPress }: FaceProps) {
  const { colors } = useTheme();
  const off = !enabled || busy;
  return (
    <View style={styles.press}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: off, busy }}
        disabled={off}
        onPress={onPress}
        style={({ pressed }) => [
          styles.button,
          { borderColor: colors.tertiary },
          (pressed || off) && styles.dimmed,
        ]}
      >
        <Text numberOfLines={1} style={[styles.label, { color: colors.text }]}>
          {label}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  press: { flex: 1, justifyContent: "center", alignItems: "flex-start", paddingHorizontal: 2 },
  button: {
    minHeight: 32,
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    paddingHorizontal: 12,
  },
  label: { fontSize: 14, lineHeight: 20, fontWeight: "500" },
  dimmed: { opacity: 0.5 },
});
