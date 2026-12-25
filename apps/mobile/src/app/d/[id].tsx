import type { Document } from "@lydie/contract";
import { queries } from "@lydie/store";
import { Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { CollectionScreen } from "@/components/collection/CollectionScreen";
import { PageEditor } from "@/components/PageEditor";
import { PageMark } from "@/components/PageMark";
import { PageTitle } from "@/components/PageTitle";
import { useDefinition } from "@/core/collection-hooks";
import { useLive } from "@/core/react";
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
  const onScrolled = (offset: number) => setTitleGone(offset > TITLE_GONE);

  let content = null;
  if (page && !collection.isLoading) {
    const definition = collection.data[0];
    const head = (
      <PageHead page={page} collection={definition !== undefined} autoFocus={isNew === "1"} />
    );
    content = definition ? (
      <CollectionScreen definition={definition} head={head} onScrolled={onScrolled} />
    ) : (
      <PageEditor
        page={page}
        markdown={found?.body?.markdown ?? ""}
        head={head}
        onScrolled={onScrolled}
      />
    );
  } else if (!page && !isLoading) {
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

type HeadProps = { page: Document; collection: boolean; autoFocus: boolean };

function PageHead({ page, collection, autoFocus }: HeadProps) {
  return (
    <View style={styles.head}>
      {page.properties.icon ? (
        <PageMark properties={page.properties} collection={collection} size={40} />
      ) : null}
      <PageTitle key={page.id} page={page} autoFocus={autoFocus} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  head: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 12, gap: 8 },
  missing: { fontSize: 15, textAlign: "center", marginTop: 48, paddingHorizontal: 20 },
});
