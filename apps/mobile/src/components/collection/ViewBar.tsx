import type { DatabaseDefinition, DatabaseView } from "@lydie/contract";
import { useRouter } from "expo-router";
import { SymbolView } from "expo-symbols";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { VIEW_SYMBOLS } from "@/components/collection/symbols";
import { filterEntries } from "@/core/collection-filter";
import { viewChoices } from "@/core/collection-view";
import { useCore } from "@/core/react";
import { useTheme } from "@/theme";

type Props = {
  definition: DatabaseDefinition;
  saved: DatabaseView;
  view: DatabaseView;
  // It is not shown as it is saved.
  edited: boolean;
};

// Under a collection's title: which view is open, and what narrows and orders it.
export function ViewBar({ definition, saved, view, edited }: Props) {
  const { store } = useCore();
  const router = useRouter();
  const { colors, marks } = useTheme();
  const { id: collection } = definition.database;
  const several = definition.views.length > 1;
  const active = filterEntries(view.config.filter).length + view.config.sorts.length;
  return (
    <View>
      <View style={styles.bar}>
        <Pressable
          accessibilityRole={several ? "button" : "text"}
          accessibilityLabel={`View: ${view.name}`}
          accessibilityHint={several ? "Shows the other views" : undefined}
          disabled={!several}
          hitSlop={{ top: 4, bottom: 4 }}
          onPress={() => router.push({ pathname: "/collection-views", params: { collection } })}
          style={({ pressed }) => [
            styles.pill,
            { backgroundColor: colors.pressed },
            pressed && styles.dimmed,
          ]}
        >
          <SymbolView name={VIEW_SYMBOLS[view.type]} size={16} tintColor={colors.secondary} />
          <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>
            {view.name}
          </Text>
          {several ? (
            <SymbolView
              name={{ ios: "chevron.down", android: "keyboard_arrow_down" }}
              size={11}
              weight="semibold"
              tintColor={colors.secondary}
            />
          ) : null}
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={active > 0 ? `Filter and sort, ${active} on` : "Filter and sort"}
          onPress={() =>
            router.push({ pathname: "/collection-filter", params: { collection, view: view.id } })
          }
          style={({ pressed }) => [styles.tool, pressed && styles.dimmed]}
        >
          <SymbolView
            name={{ ios: "line.3.horizontal.decrease", android: "filter_list" }}
            size={20}
            weight="medium"
            tintColor={active > 0 ? marks.blue : colors.secondary}
          />
          {active > 0 ? (
            <Text maxFontSizeMultiplier={1.6} style={[styles.count, { color: marks.blue }]}>
              {active}
            </Text>
          ) : null}
        </Pressable>
      </View>
      {edited ? (
        <View style={styles.edited}>
          <Text style={[styles.note, { color: colors.secondary }]}>Only you see it this way</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Reset the view"
            onPress={() => viewChoices(store).change(saved, null)}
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
