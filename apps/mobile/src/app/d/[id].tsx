import { isSheet } from "@lydie/contract";
import { queries } from "@lydie/store";
import { Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { CollectionScreen } from "@/components/collection/CollectionScreen";
import { PageEditor } from "@/components/PageEditor";
import { PageHead } from "@/components/PageHead";
import { Skeleton } from "@/components/Skeleton";
import { useDefinition } from "@/core/collection-hooks";
import { COVER_HEIGHT, pageCover } from "@/core/page-cover";
import { useCore, useLive } from "@/core/react";
import { useTheme } from "@/theme";

// Where the title has scrolled under the bar, which then shows it.
const TITLE_GONE = 48;

export default function PageScreen() {
  const { id, new: isNew } = useLocalSearchParams<{ id: string; new?: string }>();
  const { colors } = useTheme();
  const { data, isLoading } = useLive(queries.getDoc(id));
  const collection = useDefinition(id);
  const [titleGone, setTitleGone] = useState(false);
  const found = data[0];
  const page = found && !found.document.deletedAt ? found.document : null;
  const { hosted } = useCore();
  const above = page && pageCover(page.properties, hosted !== null) ? COVER_HEIGHT : 0;
  const onScrolled = (offset: number) => setTitleGone(offset > TITLE_GONE + above);

  // The page waits for its collection too: the head has its height from the start.
  const parent = useDefinition(page?.parentId ?? null);

  let content = null;
  if (page && !collection.isLoading && !parent.isLoading) {
    const definition = collection.data[0];
    const inCollection = parent.data[0];
    const record = inCollection !== undefined && isSheet(inCollection.database.config);
    const head = (
      <PageHead
        page={page}
        collection={definition !== undefined}
        parent={inCollection}
        autoFocus={isNew === "1"}
        // A record is its values: there is no text for them to push down.
        limit={record ? Number.POSITIVE_INFINITY : undefined}
      />
    );
    if (definition) {
      content = <CollectionScreen definition={definition} head={head} onScrolled={onScrolled} />;
    } else if (record) {
      content = (
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          automaticallyAdjustKeyboardInsets
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.record}
          scrollEventThrottle={16}
          onScroll={({ nativeEvent: { contentOffset, contentInset } }) =>
            onScrolled(contentOffset.y + contentInset.top)
          }
        >
          {head}
        </ScrollView>
      );
    } else {
      content = (
        <PageEditor
          page={page}
          markdown={found?.body?.markdown ?? ""}
          head={head}
          onScrolled={onScrolled}
        />
      );
    }
  } else if (page || isLoading) {
    content = (
      <ScrollView contentInsetAdjustmentBehavior="automatic">
        <Skeleton title />
      </ScrollView>
    );
  } else {
    content = (
      <Text style={[styles.missing, { color: colors.secondary }]}>
        This page is not on this device
      </Text>
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.surface }]}>
      <Stack.Screen options={{ title: titleGone && page ? page.title : "" }} />
      {content}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  record: { paddingBottom: 48 },
  missing: { fontSize: 15, textAlign: "center", marginTop: 48, paddingHorizontal: 20 },
});
