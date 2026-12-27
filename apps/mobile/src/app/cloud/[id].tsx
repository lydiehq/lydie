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
import { useHead } from "@/components/use-page-head";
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
  const { state, dispatch } = useHead(id);
  const { phase, content } = state;
  // A collection's rows, which can be thousands, belong to its views.
  const isPlain = phase === "ready" && content !== "collection";
  const pages = useLive(isPlain ? queries.children(workspaceId, id) : null);
  const collections = indexCollections(
    useLive(pages.data.length > 0 ? queries.databases(workspaceId) : null).data,
  );
  const [titleGone, setTitleGone] = useState(false);
  const onScrolled = (offset: number) => setTitleGone(offset > titleGoneAt(state.cover));

  useEffect(() => markOpen(id, "screen"), [id]);
  useEffect(() => {
    hosted?.prefetch(pages.data.slice(0, NEXT).map((child) => child.id));
  }, [hosted, pages.data]);

  if (phase === "loading") {
    return (
      <ScrollView
        style={{ backgroundColor: colors.surface }}
        contentInsetAdjustmentBehavior="automatic"
      >
        <PageBar state={state} dispatch={dispatch} />
        <Skeleton title />
      </ScrollView>
    );
  }

  const bar = <PageBar state={state} dispatch={dispatch} titleGone={titleGone} />;
  const head =
    phase === "ready" ? (
      <PageHead pageId={id} state={state} dispatch={dispatch} autoFocus={isNew === "1"} />
    ) : null;

  if (head && content === "collection") {
    return (
      <>
        {bar}
        <CollectionScreen
          collection={id}
          head={head}
          readOnly={!state.canEdit}
          onScrolled={onScrolled}
        />
      </>
    );
  }

  const children =
    head && pages.data.length > 0 ? (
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

  if (head && content === "text") {
    return (
      <View style={[styles.screen, { backgroundColor: colors.surface }]}>
        {bar}
        <HostedPageBody
          key={id}
          documentId={id}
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
      {bar}
      {head ? (
        <>
          {head}
          {children}
        </>
      ) : (
        <Text style={[styles.missing, { color: colors.secondary }]}>{state.message}</Text>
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
