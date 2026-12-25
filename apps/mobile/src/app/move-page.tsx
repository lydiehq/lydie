import { isSheet } from "@lydie/contract";
import { queries } from "@lydie/store";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { FlatList, StyleSheet } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { PageRow } from "@/components/PageRow";
import { PickRow } from "@/components/property/PickList";
import { EmptySection, SectionHeader } from "@/components/SectionHeader";
import { useAsking } from "@/core/collection-hooks";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { movePage } from "@/core/page-actions";
import { createPageTree } from "@/core/page-tree";
import { useCore, useLive } from "@/core/react";

const nothing = () => {};

// The tree, to pick where a page goes.
export default function MovePageScreen() {
  const { page: id } = useLocalSearchParams<{ page: string }>();
  const core = useCore();
  const router = useRouter();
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

  return (
    <FlatList
      data={items}
      keyExtractor={(item) => item.key}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.list}
      ListHeaderComponent={
        <PickRow label="Top level" selected={page?.parentId === null} onPress={() => pick(null)} />
      }
      renderItem={({ item }) => {
        if (item.kind === "section")
          return <SectionHeader section={item.section} onToggle={tree.toggleSection} />;
        if (item.kind === "empty") return <EmptySection />;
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
    />
  );
}

const styles = StyleSheet.create({ list: { paddingTop: 12, paddingBottom: 32 } });
