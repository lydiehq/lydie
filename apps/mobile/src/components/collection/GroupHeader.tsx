import type { DatabaseProperty, GroupKey, ViewGroup } from "@lydie/contract";
import { groupLabel, optionFor } from "@lydie/contract/collection";
import { SymbolView } from "expo-symbols";
import { memo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useTheme } from "@/theme";

type Props = {
  group: ViewGroup;
  collapsed: boolean;
  property: DatabaseProperty | undefined;
  height: number;
  onToggle: (key: GroupKey) => void;
};

export const GroupHeader = memo(function GroupHeader({
  group,
  collapsed,
  property,
  height,
  onToggle,
}: Props) {
  const { colors, options } = useTheme();
  const label = groupLabel(group.key, property);
  const option = property && group.key !== null ? optionFor(property, group.key) : null;
  const chip = option ? options[option.color] : null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${group.count}`}
      accessibilityState={{ expanded: !collapsed }}
      onPress={() => onToggle(group.key)}
      style={[styles.header, { height }]}
    >
      <Text
        numberOfLines={1}
        style={[
          styles.label,
          chip
            ? [styles.chip, { backgroundColor: chip.fill, color: chip.text }]
            : { color: colors.text },
        ]}
      >
        {label}
      </Text>
      <Text style={[styles.count, { color: colors.tertiary }]}>{group.count}</Text>
      <View style={{ transform: [{ rotate: collapsed ? "0deg" : "90deg" }] }}>
        <SymbolView
          name={{ ios: "chevron.right", android: "chevron_right" }}
          size={12}
          weight="semibold"
          tintColor={colors.tertiary}
        />
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
    paddingHorizontal: 20,
    paddingBottom: 6,
  },
  label: { fontSize: 15, lineHeight: 20, fontWeight: "600", flexShrink: 1 },
  chip: { paddingHorizontal: 8, borderRadius: 5, overflow: "hidden" },
  count: { fontSize: 15, lineHeight: 20 },
});
