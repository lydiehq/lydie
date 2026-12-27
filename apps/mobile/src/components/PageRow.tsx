import type { Document } from "@lydie/contract";
import type { PageKind } from "@lydie/contract/screens";
import { memo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { Icon } from "@/components/Icon";
import { PageMark } from "@/components/PageMark";
import { PageMenu } from "@/components/PageMenu";
import { RowSurface } from "@/components/RowSurface";
import { useTheme } from "@/theme";

type Page = { id: string; title: string } &
  // As a screen's State has it, or as the store does.
  ({ icon: string | null } | Pick<Document, "properties">);

type Props = {
  page: Page;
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
  // One place up or down among its siblings, for who cannot drag it there.
  onStep?: (id: string, by: -1 | 1) => void;
  // It is under the finger, or in the page that is.
  away?: boolean;
  // A page dragged here would go into it.
  into?: boolean;
  spaced?: boolean;
  ground?: string;
};

export const PageRow = memo(function PageRow({ menu, swipes, onStep, ...row }: Props) {
  if (!menu) return <Row {...row} />;
  const { page, expanded, onToggle, onPrepare } = row;
  return (
    <PageMenu
      page={page}
      kind={menu === true ? undefined : menu}
      expanded={expanded}
      onToggle={onToggle ? () => onToggle(page.id) : undefined}
      swipes={swipes}
      onStep={onStep ? (by) => onStep(page.id, by) : undefined}
    >
      {(onHold) => (
        <Row
          {...row}
          spaced={!swipes}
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
  away = false,
  into = false,
  spaced,
  ground,
}: Omit<Props, "menu" | "swipes" | "onStep">) {
  const { colors } = useTheme();
  const toggles = expanded !== undefined && onToggle !== undefined;
  return (
    <RowSurface
      depth={depth}
      spaced={spaced}
      ground={ground}
      selected={into}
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
      style={[toggles && styles.toggles, (disabled || away) && styles.disabled]}
    >
      <PageMark
        properties={"properties" in page ? page.properties : { icon: page.icon }}
        collection={collection}
      />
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
          style={({ pressed }) => [styles.toggle, pressed && styles.disabled]}
        >
          <View style={{ transform: [{ rotate: expanded ? "90deg" : "0deg" }] }}>
            <Icon
              name={{ ios: "chevron.right", android: "chevron_right" }}
              size={14}
              weight="semibold"
              color={colors.tertiary}
            />
          </View>
        </Pressable>
      ) : null}
    </RowSurface>
  );
}

const styles = StyleSheet.create({
  disabled: { opacity: 0.4 },
  title: { flex: 1, fontSize: 17, paddingVertical: 10 },
  // The arrow's target reaches the row's edge.
  toggles: { paddingRight: 0 },
  toggle: { width: 48, alignSelf: "stretch", alignItems: "center", justifyContent: "center" },
});
