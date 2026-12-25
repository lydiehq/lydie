import { isSheet } from "@lydie/contract";
import { queries } from "@lydie/store";
import { Stack, useLocalSearchParams } from "expo-router";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { CollectionScreen } from "@/components/collection/CollectionScreen";
import { HostedPageBody } from "@/components/HostedPageBody";
import { PageHead } from "@/components/PageHead";
import { PageRow } from "@/components/PageRow";
import { useOpenPage } from "@/components/use-open-page";
import { useDefinition } from "@/core/collection-hooks";
import { useCore, useLive } from "@/core/react";
import { useTheme } from "@/theme";

// A page of a hosted workspace: its title, its text and the pages in it.
export default function HostedPageScreen() {
  const { id, new: isNew } = useLocalSearchParams<{ id: string; new?: string }>();
  const { workspaceId } = useCore();
  const { colors } = useTheme();
  const { prepare, open } = useOpenPage();
  const { data, isLoading } = useLive(queries.getDoc(id));
  const collection = useDefinition(id);
  const definition = collection.data[0];
  const pages = useLive(queries.children(workspaceId, id));
  const access = useLive(queries.myAccess(id)).data[0]?.level;
  const page = data[0] && !data[0].document.deletedAt ? data[0].document : null;
  // A page made a moment ago has no access row until the server has it.
  const readOnly = access === "view" || access === "comment";

  const parent = useDefinition(page?.parentId ?? null);
  const inCollection = parent.data[0];
  const record = inCollection !== undefined && isSheet(inCollection.database.config);
  // Which of the screens this is, and how tall the head: both follow from the collections.
  if (page && (collection.isLoading || parent.isLoading)) return null;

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
        <Stack.Screen options={{ title: "" }} />
        <CollectionScreen
          definition={definition}
          head={head}
          readOnly={readOnly}
          onScrolled={() => {}}
        />
      </>
    );
  }

  const children =
    page && pages.data.length > 0
      ? pages.data.map((child) => (
          <PageRow key={child.id} page={child} onPrepare={prepare} onOpen={open} menu />
        ))
      : null;

  if (page && !record) {
    return (
      <View style={[styles.screen, { backgroundColor: colors.surface }]}>
        <Stack.Screen options={{ title: "" }} />
        <HostedPageBody key={page.id} documentId={page.id} head={head} pages={children} />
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
    >
      <Stack.Screen options={{ title: "" }} />
      {page ? (
        <>
          {head}
          {children}
        </>
      ) : isLoading ? null : (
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
  missing: { fontSize: 15, textAlign: "center", marginTop: 48, paddingHorizontal: 20 },
});
