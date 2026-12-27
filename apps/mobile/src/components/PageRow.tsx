import type { Document } from "@lydie/contract";
import { SymbolView } from "expo-symbols";
import { memo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { PageMark } from "@/components/PageMark";
import { PageMenu } from "@/components/PageMenu";
import type { PageKind } from "@/core/page-kind";
import { useTheme } from "@/theme";

const INDENT = 20;
// Deeper rows stand under each other: the title needs the width more.
const DEEPEST = 6;

type Props = {
  page: Pick<Document, "id" | "title" | "properties">;
  depth?: number;
  collection?: boolean;
  // Left out for a row that holds nothing: the title still lines up with its siblings'.
  expanded?: boolean;
  onToggle?: (id: string) => void;
  onPrepare: (id: string) => void;
  onOpen: (id: string) => void;
  // Shown but not to be pressed.
  disabled?: boolean;
  // A long hold opens the page's menu. `true` where the list does not know what the page is; left
  // out where a row is only picked.
  menu?: PageKind | true;
  swipes?: boolean;
};

export const PageRow = memo(function PageRow({ menu, swipes, ...row }: Props) {
  if (!menu) return <Row {...row} />;
  const { page, expanded, onToggle, onPrepare } = row;
  return (
    <PageMenu
      page={page}
      kind={menu === true ? undefined : menu}
      expanded={expanded}
      onToggle={onToggle ? () => onToggle(page.id) : undefined}
      swipes={swipes}
    >
      {(onHold) => (
        <Row
          {...row}
          onPrepare={(id) => {
            onHold();
            onPrepare(id);
          }}
        />
      )}
    </PageMenu>
  );
});

function Row({
  page,
  depth = 0,
  collection = false,
  expanded,
  onToggle,
  onPrepare,
  onOpen,
  disabled = false,
}: Omit<Props, "menu" | "swipes">) {
  const { colors } = useTheme();
  const toggles = expanded !== undefined && onToggle !== undefined;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={page.title}
      accessibilityState={{ disabled, ...(toggles ? { expanded } : {}) }}
      // On iOS the row hides the arrow in it from a screen reader.
      accessibilityActions={
        toggles
          ? [{ name: "toggle", label: expanded ? "Hide pages inside" : "Show pages inside" }]
          : undefined
      }
      onAccessibilityAction={toggles ? () => onToggle(page.id) : undefined}
      disabled={disabled}
      onPressIn={() => onPrepare(page.id)}
      onPress={() => onOpen(page.id)}
      style={({ pressed }) => [
        styles.row,
        // A held row is lifted off the list and needs its own ground.
        { paddingLeft: 20 + Math.min(depth, DEEPEST) * INDENT, backgroundColor: colors.surface },
        disabled && styles.disabled,
        pressed && { backgroundColor: colors.pressed },
      ]}
    >
      <PageMark properties={page.properties} collection={collection} />
      <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
        {page.title}
      </Text>
      {toggles ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={expanded ? `Close ${page.title}` : `Show pages in ${page.title}`}
          accessibilityState={{ expanded }}
          // A hold here opens the row's menu too, and this press does not reach the row.
          onPressIn={() => onPrepare(page.id)}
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
}

const styles = StyleSheet.create({
  row: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 10 },
  disabled: { opacity: 0.4 },
  title: { flex: 1, fontSize: 17, paddingVertical: 10, paddingRight: 12 },
  // As tall as the row and 52 wide: the arrow is small, its target is not.
  toggle: { width: 52, alignSelf: "stretch", alignItems: "center", justifyContent: "center" },
});
