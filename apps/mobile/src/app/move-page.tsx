import type { MovePageEffect, MovePageEntry, PageHit } from "@lydie/contract/screens";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { FlatList, StyleSheet, Text, TextInput } from "react-native";

import { askFirst, showToast, unhandled, useEffects } from "@/components/effects";
import { Icon } from "@/components/Icon";
import { PageRow } from "@/components/PageRow";
import { ROW, RowSurface } from "@/components/RowSurface";
import { Hit, Wide } from "@/components/SearchResults";
import { SectionHeader, ShowMore } from "@/components/SectionHeader";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { useMovePage } from "@/core/page-hooks";
import { useTheme } from "@/theme";

const nothing = () => {};

type Listed =
  | { kind: "entry"; key: string; entry: MovePageEntry }
  | { kind: "hit"; key: string; hit: PageHit }
  | { kind: "section"; key: string; section: { id: string; title: string; collapsed: boolean } }
  // The top of a section, under its name.
  | { kind: "top"; key: string; section: string; label: string; selected: boolean };

// The tree, to pick where a page goes.
export default function MovePageScreen() {
  const { page: id } = useLocalSearchParams<{ page: string }>();
  const router = useRouter();
  const { colors } = useTheme();
  const { state, screen } = useMovePage(id);
  const { dispatch } = screen;

  const perform = (effect: MovePageEffect) => {
    switch (effect.type) {
      case "close":
        router.back();
        return;
      case "confirm":
        askFirst(effect, dispatch);
        return;
      case "toast":
        showToast(effect);
        return;
      default:
        unhandled(effect);
    }
  };
  useEffects(screen, perform);

  const pick = (page: string) => dispatch({ type: "pickPage", page });
  const [first] = state.sections;
  useEffect(() => {
    if (first?.entries.length)
      collectionProbeHooks()?.movingPage({
        pageId: id,
        pick: (parentId) =>
          parentId === null ? dispatch({ type: "pickTop", section: first.id }) : pick(parentId),
      });
  });

  const listed: Listed[] = state.search
    ? state.found.map((hit) => ({ kind: "hit", key: hit.id, hit }))
    : state.sections.flatMap(({ id: section, title, collapsed, top, entries }): Listed[] => [
        ...(title === null
          ? []
          : [
              {
                kind: "section" as const,
                key: `section:${section}`,
                section: { id: section, title, collapsed },
              },
            ]),
        ...(top ? [{ kind: "top" as const, key: `top:${section}`, section, ...top }] : []),
        ...entries.map((entry) => ({ kind: "entry" as const, key: entry.id, entry })),
      ]);

  // One list for the tree and what is found, so the field in it keeps the keyboard.
  return (
    <FlatList
      data={listed}
      keyExtractor={(item) => item.key}
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.list}
      ListHeaderComponent={
        <TextInput
          accessibilityLabel="Search pages"
          placeholder="Search pages"
          placeholderTextColor={colors.secondary}
          selectionColor={colors.text}
          autoCorrect={false}
          clearButtonMode="while-editing"
          onChangeText={(text) => dispatch({ type: "search", text })}
          style={[styles.search, { color: colors.text, backgroundColor: colors.pressed }]}
        />
      }
      renderItem={({ item }) => {
        if (item.kind === "hit") return <Hit page={item.hit} onPrepare={nothing} onOpen={pick} />;
        if (item.kind === "section")
          return (
            <SectionHeader
              section={item.section}
              onToggle={(section) => dispatch({ type: "toggleSection", section })}
            />
          );
        if (item.kind === "top") {
          const { section, label, selected } = item;
          return (
            <RowSurface
              accessibilityLabel={label}
              accessibilityState={{ selected }}
              selected={selected}
              onPress={() => dispatch({ type: "pickTop", section })}
            >
              <Text style={[styles.top, { color: colors.text }]}>{label}</Text>
              {selected ? (
                <Icon
                  name={{ ios: "checkmark", android: "check" }}
                  size={16}
                  weight="semibold"
                  color={colors.text}
                />
              ) : null}
            </RowSurface>
          );
        }
        const { entry } = item;
        if (entry.kind === "more")
          return (
            <ShowMore
              depth={entry.depth}
              onPress={() => dispatch({ type: "showMore", entry: entry.id })}
            />
          );
        return (
          <PageRow
            page={entry}
            depth={entry.depth}
            collection={entry.collection}
            expanded={entry.expanded ?? undefined}
            disabled={entry.disabled}
            onToggle={(page) => dispatch({ type: "togglePage", page })}
            onPrepare={nothing}
            onOpen={pick}
          />
        );
      }}
      ListEmptyComponent={
        state.message ? (
          <>
            <Text style={[styles.empty, { color: colors.secondary }]}>{state.message}</Text>
            {state.retry ? (
              <Wide label={state.retry} onPress={() => dispatch({ type: "retry" })} />
            ) : null}
          </>
        ) : null
      }
    />
  );
}

const styles = StyleSheet.create({
  search: {
    fontSize: 17,
    minHeight: 44,
    borderRadius: ROW.radius,
    borderCurve: "continuous",
    paddingHorizontal: ROW.pad,
    marginTop: 12,
    marginBottom: 8,
  },
  top: { flex: 1, fontSize: 17, paddingVertical: 10 },
  list: { paddingTop: 4, paddingBottom: 32, paddingHorizontal: ROW.inset },
  empty: {
    fontSize: 15,
    textAlign: "center",
    marginTop: 32,
    marginBottom: 16,
    paddingHorizontal: 20,
  },
});
