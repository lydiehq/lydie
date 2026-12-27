import { SymbolView } from "expo-symbols";
import type { SymbolViewProps } from "expo-symbols";
import type { ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput } from "react-native";

import { useTheme } from "@/theme";

type Props = { placeholder: string; onType: (text: string) => void; children: ReactNode };

// A field to search with over what can be picked.
export function PickList({ placeholder, onType, children }: Props) {
  const { colors } = useTheme();
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.list}
    >
      <TextInput
        accessibilityLabel={placeholder}
        placeholder={placeholder}
        placeholderTextColor={colors.tertiary}
        selectionColor={colors.text}
        autoCorrect={false}
        clearButtonMode="while-editing"
        onChangeText={onType}
        style={[styles.search, { color: colors.text, backgroundColor: colors.pressed }]}
      />
      {children}
    </ScrollView>
  );
}

type RowProps = {
  label: string;
  selected?: boolean;
  onPress: () => void;
  icon?: SymbolViewProps["name"];
  children?: ReactNode;
};

export function PickRow({ label, selected = false, onPress, icon, children }: RowProps) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.pressed }]}
    >
      {icon ? <SymbolView name={icon} size={18} tintColor={colors.secondary} /> : null}
      {children ?? (
        <Text numberOfLines={1} style={[styles.label, { color: colors.text }]}>
          {label}
        </Text>
      )}
      {selected ? (
        <SymbolView
          name={{ ios: "checkmark", android: "check" }}
          size={16}
          weight="semibold"
          tintColor={colors.text}
        />
      ) : null}
    </Pressable>
  );
}

export function PickHeading({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <Text accessibilityRole="header" style={[styles.heading, { color: colors.secondary }]}>
      {children}
    </Text>
  );
}

export function PickNote({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  return <Text style={[styles.note, { color: colors.secondary }]}>{children}</Text>;
}

const styles = StyleSheet.create({
  list: { paddingTop: 12, paddingBottom: 32 },
  search: { fontSize: 17, minHeight: 40, borderRadius: 10, paddingHorizontal: 12, margin: 12 },
  row: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 20,
  },
  label: { flex: 1, fontSize: 17 },
  heading: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "500",
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 4,
  },
  note: { fontSize: 15, lineHeight: 20, paddingHorizontal: 20, paddingVertical: 12 },
});
