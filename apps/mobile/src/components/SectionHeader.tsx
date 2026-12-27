import { SymbolView } from "expo-symbols";
import { memo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { TreeSection } from "@/core/page-tree";
import { useTheme } from "@/theme";

type Props = {
  section: TreeSection;
  onToggle: (key: string) => void;
  // Makes a page in the section. Left out where the list only picks.
  onAdd?: (teamspaceId: string | null) => void;
};

export const SectionHeader = memo(function SectionHeader({ section, onToggle, onAdd }: Props) {
  const { colors } = useTheme();
  const { key, title, collapsed, teamspaceId } = section;
  return (
    <View style={styles.header}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ expanded: !collapsed }}
        onPress={() => onToggle(key)}
        style={styles.name}
      >
        <Text numberOfLines={1} style={[styles.title, { color: colors.secondary }]}>
          {title}
        </Text>
        <View style={{ transform: [{ rotate: collapsed ? "0deg" : "90deg" }] }}>
          <SymbolView
            name={{ ios: "chevron.right", android: "chevron_right" }}
            size={11}
            weight="semibold"
            tintColor={colors.tertiary}
          />
        </View>
      </Pressable>
      {onAdd && teamspaceId !== undefined ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`New page in ${title}`}
          onPress={() => onAdd(teamspaceId)}
          style={styles.add}
        >
          <SymbolView
            name={{ ios: "plus", android: "add" }}
            size={16}
            tintColor={colors.secondary}
          />
        </Pressable>
      ) : null}
    </View>
  );
});

export function EmptySection() {
  const { colors } = useTheme();
  return <Text style={[styles.empty, { color: colors.secondary }]}>No pages yet</Text>;
}

// `depth`: of the rows it adds to.
export function ShowMore({ depth, onPress }: { depth: number; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.more,
        { paddingLeft: 54 + Math.min(depth, 6) * 20 },
        pressed && { backgroundColor: colors.pressed },
      ]}
    >
      <Text style={[styles.moreText, { color: colors.secondary }]}>Show more</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: { minHeight: 44, marginTop: 8, flexDirection: "row" },
  name: { flex: 1, flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 20 },
  title: { flexShrink: 1, fontSize: 14, fontWeight: "600" },
  add: { width: 52, alignItems: "center", justifyContent: "center" },
  more: { minHeight: 44, justifyContent: "center" },
  moreText: { fontSize: 15 },
  empty: { fontSize: 15, paddingHorizontal: 20, paddingVertical: 8 },
});
