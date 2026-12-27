import { isSheet } from "@lydie/contract";
import { queries } from "@lydie/store";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { FlatList, StyleSheet, Text, TextInput } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { PageRow } from "@/components/PageRow";
import { PickRow } from "@/components/property/PickList";
import { Hit } from "@/components/SearchResults";
import { EmptySection, SectionHeader, ShowMore } from "@/components/SectionHeader";
import { useAsking } from "@/core/collection-hooks";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { findPages } from "@/core/find-pages";
import type { FoundPage } from "@/core/find-pages";
import { movePage } from "@/core/page-actions";
import { createPageTree } from "@/core/page-tree";
import type { TreeItem } from "@/core/page-tree";
import { useCore, useLive } from "@/core/react";
import { useTheme } from "@/theme";

const nothing = () => {};

type Listed = TreeItem | { kind: "hit"; key: string; hit: FoundPage };

// The tree, to pick where a page goes.
export default function MovePageScreen() {
  const { page: id } = useLocalSearchParams<{ page: string }>();
  const core = useCore();
  const router = useRouter();
  const { colors } = useTheme();
  const { store, workspaceId } = core;
  const page = useLive(queries.getDoc(id, { includeBody: false })).data[0]?.document;
  const databases = useLive(queries.databases(workspaceId)).data;
  // A sheet's rows have no text, so a page put there would lose sight of its own.
  const sheets = new Set(databases.filter((d) => isSheet(d.config)).map((d) => d.id));
  // Open where Home is, but its own: what is opened to look around does not stay open there.
  const [tree] = useState(() =>
    createPageTree(store, workspaceId, {
      favorites: false,
      expanded: core.tree
        .getSnapshot()
        .rows.filter((row) => row.expanded && row.id !== id)
        .map((row) => row.id),
    }),
  );
  useEffect(() => () => tree.close(), [tree]);
  const { me } = useAsking();
  useLayoutEffect(() => {
    if (core.hosted) tree.signedInAs(me);
  }, [tree, core.hosted, me]);
  const { items } = useSyncExternalStore(tree.subscribe, tree.getSnapshot);
  const [text, setText] = useState("");
  const [found, setFound] = useState<readonly FoundPage[]>([]);
  useEffect(() => {
    if (!text) return;
    let stale = false;
    // Only pages on this phone can be moved to.
    findPages({ ...core, hosted: null }, text, (pages) => {
      if (!stale) setFound(pages);
    }).catch((error: unknown) => console.error("Search failed", error));
    return () => {
      stale = true;
    };
  }, [core, text]);

  const pick = (parentId: string | null) => {
    if (!page || page.parentId === parentId) {
      router.back();
      return;
    }
    // A move that is refused leaves the sheet, to pick another place.
    movePage(core, id, parentId).then(() => router.back(), alertFailure("Could not move the page"));
  };
  useEffect(() => {
    if (page) collectionProbeHooks()?.movingPage({ pageId: id, pick });
  });

  // Not into the page itself, what is in it, or a sheet and its rows.
  const refused = ({ id: other, place }: FoundPage) =>
    other === id ||
    sheets.has(other) ||
    (place?.above.some((crumb) => crumb.id === id || sheets.has(crumb.id)) ?? false);
  const listed: Listed[] = text
    ? found.filter((each) => !refused(each)).map((hit) => ({ kind: "hit", key: hit.id, hit }))
    : [...items];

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
        <>
          <TextInput
            accessibilityLabel="Search pages"
            placeholder="Search pages"
            placeholderTextColor={colors.secondary}
            selectionColor={colors.text}
            autoCorrect={false}
            clearButtonMode="while-editing"
            onChangeText={(typed) => setText(typed.trim())}
            style={[styles.search, { color: colors.text, backgroundColor: colors.pressed }]}
          />
          {text ? null : (
            <PickRow
              label="Top level"
              selected={page?.parentId === null}
              onPress={() => pick(null)}
            />
          )}
        </>
      }
      renderItem={({ item }) => {
        if (item.kind === "hit") return <Hit page={item.hit} onPrepare={nothing} onOpen={pick} />;
        if (item.kind === "section")
          return <SectionHeader section={item.section} onToggle={tree.toggleSection} />;
        if (item.kind === "empty") return <EmptySection />;
        if (item.kind === "more")
          return <ShowMore depth={item.depth} onPress={() => tree.showMore(item.level)} />;
        if (item.kind === "jump") return null;
        const { row } = item;
        return (
          <PageRow
            page={row.page}
            depth={row.depth}
            collection={row.collection}
            // The page itself stays closed: it cannot go into what is in it.
            expanded={row.expandable && row.id !== id ? row.expanded : undefined}
            disabled={row.id === id || sheets.has(row.id)}
            onToggle={tree.toggle}
            onPrepare={nothing}
            onOpen={pick}
          />
        );
      }}
      ListEmptyComponent={
        text ? (
          <Text style={[styles.empty, { color: colors.secondary }]}>No pages match “{text}”</Text>
        ) : null
      }
    />
  );
}

const styles = StyleSheet.create({
  search: {
    fontSize: 17,
    minHeight: 44,
    borderRadius: 10,
    paddingHorizontal: 12,
    marginHorizontal: 12,
    marginTop: 12,
    marginBottom: 4,
  },
  list: { paddingTop: 4, paddingBottom: 32 },
  empty: { fontSize: 15, textAlign: "center", marginTop: 32, paddingHorizontal: 20 },
});
