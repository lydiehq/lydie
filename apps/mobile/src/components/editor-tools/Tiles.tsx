import type { SymbolViewProps } from "expo-symbols";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { Icon } from "@/components/Icon";
import { useTheme } from "@/theme";

export type Tile = {
  id: string;
  label: string;
  icon: SymbolViewProps["name"];
  selected?: boolean;
  onPress: () => void;
};

// Beyond this two words no longer fit in half a phone.
const ONE_COLUMN_FROM = 1.4;

// Choices two abreast under a heading.
export function Tiles({ title, tiles }: { title: string; tiles: Tile[] }) {
  const { colors } = useTheme();
  const { fontScale } = useWindowDimensions();
  const width = fontScale >= ONE_COLUMN_FROM ? styles.whole : styles.half;
  return (
    <View>
      <Text accessibilityRole="header" style={[styles.title, { color: colors.secondary }]}>
        {title}
      </Text>
      <View style={styles.tiles}>
        {tiles.map(({ id, label, icon, selected = false, onPress }) => (
          <View key={id} style={width}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ selected }}
              onPress={onPress}
              style={({ pressed }) => [
                styles.tile,
                {
                  borderColor: selected ? colors.outline : colors.border,
                  backgroundColor: pressed ? colors.rowPressed : colors.elevated,
                },
              ]}
            >
              <Icon name={icon} size={18} color={colors.secondary} />
              <Text numberOfLines={2} style={[styles.label, { color: colors.text }]}>
                {label}
              </Text>
            </Pressable>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  title: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "500",
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 6,
  },
  tiles: { flexDirection: "row", flexWrap: "wrap", paddingHorizontal: 8 },
  half: { width: "50%", padding: 4 },
  whole: { width: "100%", padding: 4 },
  tile: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
  },
  label: { flex: 1, fontSize: 15 },
});
