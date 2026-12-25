import type { Document } from "@lydie/contract";
import { queries } from "@lydie/store";
import { Stack, useLocalSearchParams } from "expo-router";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { CollectionScreen } from "@/components/collection/CollectionScreen";
import { PageMark } from "@/components/PageMark";
import { PageRow } from "@/components/PageRow";
import { PageTitle } from "@/components/PageTitle";
import { useOpenPage } from "@/components/use-open-page";
import { useDefinition } from "@/core/collection-hooks";
import { useCore, useLive } from "@/core/react";
import { useTheme } from "@/theme";

// A page of a hosted workspace: its title and the pages in it. Its text is not read or written here.
export default function HostedPageScreen() {
  const { id, new: isNew } = useLocalSearchParams<{ id: string; new?: string }>();
  const { workspaceId } = useCore();
  const { colors } = useTheme();
  const { prepare, open } = useOpenPage();
  const { data, isLoading } = useLive(queries.getDoc(id));
  const definition = useDefinition(id).data[0];
  const collection = definition !== undefined;
  const pages = useLive(queries.children(workspaceId, id));
  const access = useLive(queries.myAccess(id)).data[0]?.level;
  const page = data[0] && !data[0].document.deletedAt ? data[0].document : null;
  // A page made a moment ago has no access row until the server has it.
  const readOnly = access === "view" || access === "comment";

  if (page && definition) {
    return (
      <>
        <Stack.Screen options={{ title: "" }} />
        <CollectionScreen
          definition={definition}
          head={<Head page={page} collection readOnly={readOnly} autoFocus={isNew === "1"} />}
          readOnly={readOnly}
          onScrolled={() => {}}
        />
      </>
    );
  }

  return (
    <ScrollView
      style={{ backgroundColor: colors.surface }}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
    >
      <Stack.Screen options={{ title: "" }} />
      {page ? (
        <>
          <Head page={page} collection={collection} readOnly={readOnly} autoFocus={isNew === "1"} />
          {collection ? null : (
            <Text style={[styles.placeholder, { color: colors.secondary }]}>
              Editing hosted pages on the phone is coming. Open this page on the web or in the
              desktop app to read and write its text.
            </Text>
          )}
          {pages.data.map((child) => (
            <PageRow key={child.id} page={child} onPrepare={prepare} onOpen={open} />
          ))}
        </>
      ) : isLoading ? null : (
        <Text style={[styles.missing, { color: colors.secondary }]}>
          This page is not on this device
        </Text>
      )}
    </ScrollView>
  );
}

type HeadProps = { page: Document; collection: boolean; readOnly: boolean; autoFocus: boolean };

function Head({ page, collection, readOnly, autoFocus }: HeadProps) {
  const { colors } = useTheme();
  return (
    <View style={styles.head}>
      {page.properties.icon ? (
        <PageMark properties={page.properties} collection={collection} size={40} />
      ) : null}
      {readOnly ? (
        <Text style={[styles.title, { color: colors.text }]}>{page.title}</Text>
      ) : (
        <PageTitle key={page.id} page={page} autoFocus={autoFocus} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: 48 },
  head: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 12, gap: 8 },
  title: { fontSize: 30, lineHeight: 37, fontWeight: "700", letterSpacing: -0.4 },
  placeholder: { fontSize: 15, lineHeight: 21, paddingHorizontal: 20, paddingVertical: 12 },
  missing: { fontSize: 15, textAlign: "center", marginTop: 48, paddingHorizontal: 20 },
});
