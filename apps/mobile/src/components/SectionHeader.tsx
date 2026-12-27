import { memo } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { Icon } from "@/components/Icon";
import { markSize } from "@/components/PageMark";
import { ROW, RowSurface } from "@/components/RowSurface";
import { useTheme } from "@/theme";

type Props = {
  section: { id: string; title: string | null; collapsed: boolean };
  onToggle: (section: string) => void;
  // Makes a page in the section. Left out where the list only picks.
  onAdd?: ((section: string) => void) | undefined;
};

export const SectionHeader = memo(function SectionHeader({ section, onToggle, onAdd }: Props) {
  const { colors } = useTheme();
  const { id, collapsed } = section;
  const title = section.title ?? "";
  return (
    <View style={styles.header}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ expanded: !collapsed }}
        onPress={() => onToggle(id)}
        style={styles.name}
      >
        <Text numberOfLines={1} style={[styles.title, { color: colors.secondary }]}>
          {title}
        </Text>
        <View style={{ transform: [{ rotate: collapsed ? "0deg" : "90deg" }] }}>
          <Icon
            name={{ ios: "chevron.right", android: "chevron_right" }}
            size={11}
            weight="semibold"
            color={colors.tertiary}
          />
        </View>
      </Pressable>
      {onAdd ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`New page in ${title}`}
          onPress={() => onAdd(id)}
          style={styles.add}
        >
          <Icon name={{ ios: "plus", android: "add" }} size={16} color={colors.secondary} />
        </Pressable>
      ) : null}
    </View>
  );
});

export function EmptySection({ message }: { message: string }) {
  const { colors } = useTheme();
  return <Text style={[styles.empty, { color: colors.secondary }]}>{message}</Text>;
}

// `depth`: of the rows it adds to.
export function ShowMore({ depth, onPress }: { depth: number; onPress: () => void }) {
  const { colors } = useTheme();
  const { fontScale } = useWindowDimensions();
  return (
    <RowSurface depth={depth} onPress={onPress}>
      <View style={{ width: markSize(fontScale) }} />
      <Text style={[styles.moreText, { color: colors.secondary }]}>Show more</Text>
    </RowSurface>
  );
}

const styles = StyleSheet.create({
  header: { minHeight: 44, marginTop: 8, flexDirection: "row" },
  name: { flex: 1, flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: ROW.pad },
  title: { flexShrink: 1, fontSize: 14, fontWeight: "600" },
  add: { width: 48, alignItems: "center", justifyContent: "center" },
  moreText: { flex: 1, fontSize: 15 },
  empty: { fontSize: 15, paddingHorizontal: ROW.pad, paddingVertical: 8 },
});
