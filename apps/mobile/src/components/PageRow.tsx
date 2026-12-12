import type { Document } from "@lydie/contract";
import { SymbolView } from "expo-symbols";
import { memo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { PageMark } from "@/components/PageMark";
import { useTheme } from "@/theme";

const INDENT = 20;

type Props = {
  page: Pick<Document, "id" | "title" | "properties">;
  depth?: number;
  collection?: boolean;
  // Left out for a row that holds nothing: the title still lines up with its siblings'.
  expanded?: boolean;
  onToggle?: (id: string) => void;
  onPrepare: (id: string) => void;
  onOpen: (id: string) => void;
};

export const PageRow = memo(function PageRow({
  page,
  depth = 0,
  collection = false,
  expanded,
  onToggle,
  onPrepare,
  onOpen,
}: Props) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={page.title}
      onPressIn={() => onPrepare(page.id)}
      onPress={() => onOpen(page.id)}
      style={({ pressed }) => [
        styles.row,
        { paddingLeft: 20 + depth * INDENT },
        pressed && { backgroundColor: colors.pressed },
      ]}
    >
      <PageMark properties={page.properties} collection={collection} />
      <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
        {page.title}
      </Text>
      {expanded !== undefined && onToggle ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={expanded ? `Close ${page.title}` : `Show pages in ${page.title}`}
          accessibilityState={{ expanded }}
          onPress={() => onToggle(page.id)}
          style={styles.toggle}
        >
          <View style={{ transform: [{ rotate: expanded ? "90deg" : "0deg" }] }}>
            <SymbolView
              name={{ ios: "chevron.right", android: "chevron_right" }}
              size={14}
              weight="semibold"
              tintColor={colors.tertiary}
            />
          </View>
        </Pressable>
      ) : null}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: { minHeight: 46, flexDirection: "row", alignItems: "center", gap: 10 },
  title: { flex: 1, fontSize: 17, paddingVertical: 10, paddingRight: 12 },
  // As tall as the row and 52 wide: the arrow is small, its target is not.
  toggle: { width: 52, alignSelf: "stretch", alignItems: "center", justifyContent: "center" },
});
