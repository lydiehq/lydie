import type { ReactNode, Ref } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import type { TextInputProps } from "react-native";

import { useTheme } from "@/theme";

type FieldProps = TextInputProps & { ref?: Ref<TextInput>; label: string };

export function Field({ label, style, ...props }: FieldProps) {
  const { colors } = useTheme();
  return (
    <TextInput
      accessibilityLabel={label}
      placeholder={label}
      placeholderTextColor={colors.tertiary}
      selectionColor={colors.text}
      style={[styles.field, { color: colors.text, borderColor: colors.tertiary }, style]}
      {...props}
    />
  );
}

type ButtonProps = {
  title: string;
  onPress: () => void;
  // The one the screen is for is filled.
  primary?: boolean;
  pending?: boolean;
  disabled?: boolean;
};

export function FormButton({ title, onPress, primary, pending, disabled }: ButtonProps) {
  const { colors } = useTheme();
  const ink = primary ? colors.surface : colors.text;
  const off = disabled || pending;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: off, busy: pending }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        primary
          ? { backgroundColor: colors.text, borderColor: colors.text }
          : { borderColor: colors.tertiary },
        (pressed || disabled) && styles.dimmed,
      ]}
    >
      {pending ? (
        <ActivityIndicator color={ink} />
      ) : (
        <Text style={[styles.buttonText, { color: ink }]}>{title}</Text>
      )}
    </Pressable>
  );
}

type RowProps = {
  // Beside the title.
  mark?: ReactNode;
  title: string;
  detail?: string;
  selected?: boolean;
  onPress: () => void;
};

export function ChoiceRow({ mark, title, detail, selected = false, onPress }: RowProps) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      // Without the mark's letter and the tick.
      accessibilityLabel={[title, detail].filter(Boolean).join(", ")}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.pressed }]}
    >
      {mark}
      <View style={styles.rowText}>
        <Text numberOfLines={1} style={[styles.rowTitle, { color: colors.text }]}>
          {title}
        </Text>
        {detail ? <Note>{detail}</Note> : null}
      </View>
      {selected ? <Text style={[styles.rowTitle, { color: colors.text }]}>✓</Text> : null}
    </Pressable>
  );
}

export function Note({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  return <Text style={[styles.note, { color: colors.secondary }]}>{children}</Text>;
}

const styles = StyleSheet.create({
  field: {
    minHeight: 48,
    fontSize: 17,
    paddingHorizontal: 14,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  button: {
    minHeight: 48,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  buttonText: { fontSize: 17, fontWeight: "600" },
  dimmed: { opacity: 0.6 },
  row: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 20,
    paddingVertical: 8,
  },
  rowText: { flex: 1, gap: 2 },
  rowTitle: { fontSize: 17 },
  note: { fontSize: 15, lineHeight: 20 },
});
