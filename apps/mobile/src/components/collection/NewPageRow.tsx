import { Pressable, StyleSheet, Text } from "react-native";

import { Icon } from "@/components/Icon";
import { ROW } from "@/components/RowSurface";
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
        { marginHorizontal: inset - ROW.pad },
        pressed && { backgroundColor: colors.pressed },
      ]}
    >
      <Icon name={{ ios: "plus", android: "add" }} size={15} color={colors.secondary} />
      <Text style={[styles.text, { color: colors.secondary }]}>New page</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: ROW.height,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: ROW.pad,
    borderRadius: ROW.radius,
    borderCurve: "continuous",
  },
  text: { fontSize: 15, lineHeight: 20 },
});
