import { isSheet } from "@lydie/contract";
import { queries } from "@lydie/store";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { CollectionScreen } from "@/components/collection/CollectionScreen";
import { HostedPageBody } from "@/components/HostedPageBody";
import { PageBar } from "@/components/PageBar";
import { PageHead } from "@/components/PageHead";
import { PageRow } from "@/components/PageRow";
import { ROW } from "@/components/RowSurface";
import { Skeleton } from "@/components/Skeleton";
import { useOpenPage } from "@/components/use-open-page";
import { useDefinition } from "@/core/collection-hooks";
import { markOpen } from "@/core/open-marks";
import { titleGoneAt } from "@/core/page-cover";
import { indexCollections } from "@/core/page-kind";
import { useCore, useLive } from "@/core/react";
import { useTheme } from "@/theme";

// How many of the pages in a page are fetched as it opens.
const NEXT = 20;

// A page of a hosted workspace: its title, its text and the pages in it.
export default function HostedPageScreen() {
  const { id, new: isNew } = useLocalSearchParams<{ id: string; new?: string }>();
  const { workspaceId, hosted } = useCore();
  const { colors } = useTheme();
  const { prepare, open } = useOpenPage();
  const { data, isLoading } = useLive(queries.getDoc(id));
  const collection = useDefinition(id);
  const definition = collection.data[0];
  // A collection's rows, which can be thousands, belong to its views.
  const isPlain = !collection.isLoading && !definition;
  const pages = useLive(isPlain ? queries.children(workspaceId, id) : null);
  const collections = indexCollections(
    useLive(pages.data.length > 0 ? queries.databases(workspaceId) : null).data,
  );
  const access = useLive(queries.myAccess(id)).data[0]?.level;
  const page = data[0] && !data[0].document.deletedAt ? data[0].document : null;
  const [titleGone, setTitleGone] = useState(false);
  const goneAt = titleGoneAt(page?.properties ?? {}, true);
  const onScrolled = (offset: number) => setTitleGone(offset > goneAt);
  // A page made a moment ago has no access row until the server has it.
  const readOnly = access === "view" || access === "comment";

  const parent = useDefinition(page?.parentId ?? null);
  const inCollection = parent.data[0];
  const record = inCollection !== undefined && isSheet(inCollection.database.config);

  useEffect(() => markOpen(id, "screen"), [id]);
  useEffect(() => {
    hosted?.prefetch(pages.data.slice(0, NEXT).map((child) => child.id));
  }, [hosted, pages.data]);

  // Which of the screens this is, and how tall the head: both follow from the collections.
  if (page ? collection.isLoading || parent.isLoading : isLoading) {
    return (
      <ScrollView
        style={{ backgroundColor: colors.surface }}
        contentInsetAdjustmentBehavior="automatic"
      >
        <PageBar id={id} title={page?.title} />
        <Skeleton title />
      </ScrollView>
    );
  }

  const head = page ? (
    <PageHead
      page={page}
      collection={definition !== undefined}
      parent={inCollection}
      autoFocus={isNew === "1"}
      readOnly={readOnly}
      limit={record ? Number.POSITIVE_INFINITY : undefined}
    />
  ) : null;

  if (page && definition) {
    return (
      <>
        <PageBar id={id} title={page.title} titleGone={titleGone} />
        <CollectionScreen
          definition={definition}
          head={head}
          readOnly={readOnly}
          onScrolled={onScrolled}
        />
      </>
    );
  }

  const children =
    page && pages.data.length > 0 ? (
      <View style={styles.pages}>
        {pages.data.map((child) => (
          <PageRow
            key={child.id}
            page={child}
            collection={collections.has(child.id)}
            onPrepare={prepare}
            onOpen={open}
            menu
          />
        ))}
      </View>
    ) : null;

  if (page && !record) {
    return (
      <View style={[styles.screen, { backgroundColor: colors.surface }]}>
        <PageBar id={id} title={page.title} titleGone={titleGone} canAdd={!readOnly} />
        <HostedPageBody
          key={page.id}
          documentId={page.id}
          head={head}
          pages={children}
          onScrolled={onScrolled}
        />
      </View>
    );
  }

  return (
    <ScrollView
      style={{ backgroundColor: colors.surface }}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      scrollEventThrottle={16}
      onScroll={({ nativeEvent: { contentOffset, contentInset } }) =>
        onScrolled(contentOffset.y + contentInset.top)
      }
    >
      <PageBar id={id} title={page?.title} titleGone={titleGone} />
      {page ? (
        <>
          {head}
          {children}
        </>
      ) : (
        <Text style={[styles.missing, { color: colors.secondary }]}>
          This page is not on this device
        </Text>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { paddingBottom: 48 },
  pages: { paddingHorizontal: ROW.inset },
  missing: { fontSize: 15, textAlign: "center", marginTop: 48, paddingHorizontal: 20 },
});
