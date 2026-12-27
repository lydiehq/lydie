import { SymbolView } from "expo-symbols";
import { Pressable, StyleSheet, Text } from "react-native";

import { useTheme } from "@/theme";

type Props = { label?: string; inset?: number; onPress: () => void };

export function NewPageRow({ label = "New page", inset = 20, onPress }: Props) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        { paddingHorizontal: inset },
        pressed && { backgroundColor: colors.pressed },
      ]}
    >
      <SymbolView name={{ ios: "plus", android: "add" }} size={15} tintColor={colors.secondary} />
      <Text style={[styles.text, { color: colors.secondary }]}>New page</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 46, flexDirection: "row", alignItems: "center", gap: 8 },
  text: { fontSize: 15, lineHeight: 20 },
});
