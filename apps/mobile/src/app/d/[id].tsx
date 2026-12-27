import { queries } from "@lydie/store";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { CollectionScreen } from "@/components/collection/CollectionScreen";
import { PageBar } from "@/components/PageBar";
import { PageEditor } from "@/components/PageEditor";
import { PageHead } from "@/components/PageHead";
import { Skeleton } from "@/components/Skeleton";
import { useHead } from "@/components/use-page-head";
import { titleGoneAt } from "@/core/page-cover";
import { useLive } from "@/core/react";
import { useTheme } from "@/theme";

export default function PageScreen() {
  const { id, new: isNew } = useLocalSearchParams<{ id: string; new?: string }>();
  const { colors } = useTheme();
  const { state, dispatch } = useHead(id);
  const [found] = useLive(queries.getDoc(id)).data;
  const [titleGone, setTitleGone] = useState(false);
  const onScrolled = (offset: number) => setTitleGone(offset > titleGoneAt(state.cover));

  let content = null;
  if (state.phase === "gone" || state.phase === "failed") {
    content = <Text style={[styles.missing, { color: colors.secondary }]}>{state.message}</Text>;
  } else if (state.phase === "loading" || !found) {
    content = (
      <ScrollView contentInsetAdjustmentBehavior="automatic">
        <Skeleton title />
      </ScrollView>
    );
  } else {
    const head = (
      <PageHead pageId={id} state={state} dispatch={dispatch} autoFocus={isNew === "1"} />
    );
    if (state.content === "collection") {
      content = <CollectionScreen collection={id} head={head} onScrolled={onScrolled} />;
    } else if (state.content === "record") {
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
          page={found.document}
          markdown={found.body?.markdown ?? ""}
          head={head}
          onScrolled={onScrolled}
        />
      );
    }
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.surface }]}>
      <PageBar state={state} dispatch={dispatch} titleGone={titleGone} />
      {content}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  record: { paddingBottom: 48 },
  missing: { fontSize: 15, textAlign: "center", marginTop: 48, paddingHorizontal: 20 },
});
