import type { CollectionState } from "@lydie/contract/screens";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { Dispatch } from "@/components/collection/body-props";
import { VIEW_SYMBOLS } from "@/components/collection/symbols";
import { Icon } from "@/components/Icon";
import { useTheme } from "@/theme";

type Props = {
  state: Pick<CollectionState, "views" | "narrowing" | "edited">;
  view: CollectionState["views"][number];
  dispatch: Dispatch;
};

// Under a collection's title: which view is open, and what narrows and orders it.
export function ViewBar({ state, view, dispatch }: Props) {
  const { colors, marks } = useTheme();
  const several = state.views.length > 1;
  const active = state.narrowing.length;
  return (
    <View>
      <View style={styles.bar}>
        <Pressable
          accessibilityRole={several ? "button" : "text"}
          accessibilityLabel={`View: ${view.name}`}
          accessibilityHint={several ? "Shows the other views" : undefined}
          disabled={!several}
          hitSlop={{ top: 4, bottom: 4 }}
          onPress={() => dispatch({ type: "showViews" })}
          style={({ pressed }) => [
            styles.pill,
            { backgroundColor: colors.pressed },
            pressed && styles.dimmed,
          ]}
        >
          <Icon name={VIEW_SYMBOLS[view.type]} size={16} color={colors.secondary} />
          <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>
            {view.name}
          </Text>
          {several ? (
            <Icon
              name={{ ios: "chevron.down", android: "keyboard_arrow_down" }}
              size={11}
              weight="semibold"
              color={colors.secondary}
            />
          ) : null}
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            active > 0 ? `View options, ${active} filters and sorts` : "View options"
          }
          onPress={() => dispatch({ type: "showOptions" })}
          style={({ pressed }) => [styles.tool, pressed && styles.dimmed]}
        >
          <Icon
            name={{ ios: "slider.horizontal.3", android: "tune" }}
            size={20}
            weight="medium"
            color={active > 0 ? marks.blue : colors.secondary}
          />
          {active > 0 ? (
            <Text maxFontSizeMultiplier={1.6} style={[styles.count, { color: marks.blue }]}>
              {active}
            </Text>
          ) : null}
        </Pressable>
      </View>
      {state.edited ? (
        <View style={styles.edited}>
          <Text style={[styles.note, { color: colors.secondary }]}>Only you see it this way</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Reset the view"
            onPress={() => dispatch({ type: "resetView" })}
            style={styles.reset}
          >
            <Text style={[styles.note, styles.strong, { color: colors.text }]}>Reset</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingLeft: 20,
    paddingRight: 8,
    marginBottom: 8,
  },
  pill: {
    minHeight: 36,
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 13,
    paddingVertical: 6,
    borderRadius: 18,
    // As the title's letters: the pill's ground stands a little out of the column.
    marginLeft: -4,
  },
  name: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: "600" },
  tool: {
    minWidth: 44,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: 12,
  },
  count: { fontSize: 15, fontWeight: "600", fontVariant: ["tabular-nums"] },
  dimmed: { opacity: 0.5 },
  edited: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: 20,
    marginTop: -8,
  },
  reset: { minHeight: 44, justifyContent: "center", paddingHorizontal: 20 },
  note: { fontSize: 13, lineHeight: 18 },
  strong: { fontWeight: "600" },
});
