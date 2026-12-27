import type { CollectionBoardColumn, CollectionSection } from "@lydie/contract/screens";
import { memo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { Icon } from "@/components/Icon";
import { useTheme } from "@/theme";

type Props = {
  group: Pick<CollectionSection | CollectionBoardColumn, "id" | "label" | "color" | "count">;
  collapsed: boolean;
  height: number;
  inset?: number;
  onToggle?: (id: string) => void;
  // Left out where a page cannot be put in the group.
  onAdd?: (id: string) => void;
};

export const GroupHeader = memo(function GroupHeader({
  group,
  collapsed,
  height,
  inset = 20,
  onToggle,
  onAdd,
}: Props) {
  const { colors, options } = useTheme();
  const { label } = group;
  const chip = group.color ? options[group.color] : null;
  return (
    <View style={[styles.header, { height, paddingLeft: inset }]}>
      <Pressable
        accessibilityRole={onToggle ? "button" : "header"}
        accessibilityLabel={`${label}, ${group.count}`}
        accessibilityState={onToggle ? { expanded: !collapsed } : undefined}
        disabled={!onToggle}
        onPress={() => onToggle?.(group.id)}
        style={styles.name}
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
        <Text style={[styles.count, { color: colors.secondary }]}>{group.count}</Text>
        {onToggle ? (
          <View style={{ transform: [{ rotate: collapsed ? "0deg" : "90deg" }] }}>
            <Icon
              name={{ ios: "chevron.right", android: "chevron_right" }}
              size={12}
              weight="semibold"
              color={colors.tertiary}
            />
          </View>
        ) : null}
      </Pressable>
      {onAdd ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`New page in ${label}`}
          hitSlop={8}
          onPress={() => onAdd(group.id)}
          style={styles.add}
        >
          <Icon name={{ ios: "plus", android: "add" }} size={16} color={colors.secondary} />
        </Pressable>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "stretch" },
  name: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8 },
  add: { width: 52, alignItems: "center", justifyContent: "center" },
  label: { fontSize: 14, lineHeight: 20, fontWeight: "600", flexShrink: 1 },
  chip: { paddingHorizontal: 7, borderRadius: 5, overflow: "hidden" },
  count: { fontSize: 14, lineHeight: 20, fontVariant: ["tabular-nums"] },
});
