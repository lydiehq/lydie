import type { PageHit, SearchEffect } from "@lydie/contract/screens";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";

import { feel, showToast, unhandled, useEffects } from "@/components/effects";
import { PageMark } from "@/components/PageMark";
import { PageMenu } from "@/components/PageMenu";
import { ROW, RowSurface } from "@/components/RowSurface";
import { useOpenPage } from "@/components/use-open-page";
import { useSearch } from "@/core/page-hooks";
import { useTheme } from "@/theme";

// What is found for `text`; before anything is typed, the pages to jump back to.
export function SearchResults({ text }: { text: string }) {
  const { colors } = useTheme();
  const { prepare, open } = useOpenPage();
  const { state, screen } = useSearch(text);
  const { dispatch } = screen;
  const { phase, heading, hits, message, retry, create } = state;

  const perform = (effect: SearchEffect) => {
    switch (effect.type) {
      case "openPage":
        open(effect.page, { isNew: effect.isNew });
        return;
      case "preparePage":
        prepare(effect.page);
        return;
      case "toast":
        showToast(effect);
        return;
      case "haptic":
        feel(effect);
        return;
      default:
        unhandled(effect);
    }
  };
  useEffects(screen, perform);

  return (
    <FlatList
      data={hits}
      keyExtractor={(page) => page.id}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.list}
      keyboardShouldPersistTaps="handled"
      // Without a word typed, the list goes with the keyboard: a scroll must not take it away.
      keyboardDismissMode={text ? "on-drag" : "none"}
      ListHeaderComponent={
        heading ? (
          <Text accessibilityRole="header" style={[styles.heading, { color: colors.secondary }]}>
            {heading}
          </Text>
        ) : null
      }
      renderItem={({ item }) => (
        <PageMenu page={item} label={spoken(item)}>
          {(onHold) => (
            <Hit
              page={item}
              onPrepare={(page) => {
                onHold();
                dispatch({ type: "pressPage", page });
              }}
              onOpen={(page) => dispatch({ type: "openPage", page })}
            />
          )}
        </PageMenu>
      )}
      // Under the rows that are there: what comes adds more below them.
      ListFooterComponent={
        hits.length > 0 || phase === "loading" ? (
          <>
            {message ? (
              <Text style={[styles.searching, { color: colors.secondary }]}>{message}</Text>
            ) : null}
            {retry ? <Wide label={retry} onPress={() => dispatch({ type: "retry" })} /> : null}
          </>
        ) : null
      }
      ListEmptyComponent={
        phase !== "loading" && message ? (
          <View style={styles.empty}>
            <Text style={[styles.emptyText, { color: colors.secondary }]}>{message}</Text>
            {retry ? <Wide label={retry} onPress={() => dispatch({ type: "retry" })} /> : null}
            {create ? (
              <Wide label={create} onPress={() => dispatch({ type: "createPage" })} />
            ) : null}
          </View>
        ) : null
      }
    />
  );
}

export function Wide({ label, onPress }: { label: string; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.create,
        { borderColor: colors.outline },
        pressed && { backgroundColor: colors.pressed },
      ]}
    >
      <Text numberOfLines={1} style={[styles.createText, { color: colors.text }]}>
        {label}
      </Text>
    </Pressable>
  );
}

type HitProps = {
  page: PageHit;
  onPrepare: (id: string) => void;
  onOpen: (id: string) => void;
};

export function Hit({ page, onPrepare, onOpen }: HitProps) {
  const { colors } = useTheme();
  return (
    <RowSurface
      accessibilityLabel={spoken(page)}
      onPressIn={() => onPrepare(page.id)}
      onPress={() => onOpen(page.id)}
      style={styles.hit}
    >
      <PageMark properties={{ icon: page.icon }} collection={page.collection} />
      <View style={styles.words}>
        <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
          {page.title}
        </Text>
        {page.where ? (
          // The nearest page says most, so a long way is cut at its start.
          <Text
            numberOfLines={1}
            ellipsizeMode="head"
            style={[styles.where, { color: colors.secondary }]}
          >
            {page.where}
          </Text>
        ) : null}
        {page.snippet.length > 0 ? <Snippet parts={page.snippet} /> : null}
      </View>
    </RowSurface>
  );
}

const spoken = ({ title, where, snippet }: PageHit): string =>
  [title, where && `in ${where}`, snippet.map((part) => part.text).join("")]
    .filter(Boolean)
    .join(", ");

function Snippet({ parts }: { parts: PageHit["snippet"] }) {
  const { colors } = useTheme();
  return (
    <Text numberOfLines={2} style={[styles.snippet, { color: colors.secondary }]}>
      {parts.map(({ text, marked }, i) =>
        marked ? (
          // oxlint-disable-next-line react/no-array-index-key -- the parts of one string
          <Text key={i} style={{ color: colors.text, fontWeight: "600" }}>
            {text}
          </Text>
        ) : (
          text
        ),
      )}
    </Text>
  );
}

const styles = StyleSheet.create({
  heading: { fontSize: 14, fontWeight: "600", paddingHorizontal: ROW.pad, paddingVertical: 10 },
  list: { paddingHorizontal: ROW.inset, paddingBottom: 48 },
  hit: { alignItems: "flex-start", paddingVertical: 9 },
  words: { flex: 1, gap: 2 },
  title: { fontSize: 17 },
  where: { fontSize: 13 },
  snippet: { fontSize: 14, lineHeight: 19 },
  searching: { fontSize: 14, paddingHorizontal: ROW.pad, paddingVertical: 12 },
  empty: { alignItems: "center", gap: 16, marginTop: 48, paddingHorizontal: 20 },
  emptyText: { fontSize: 15, textAlign: "center" },
  create: {
    alignSelf: "center",
    minHeight: 44,
    maxWidth: "100%",
    justifyContent: "center",
    paddingHorizontal: 16,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  createText: { fontSize: 16, fontWeight: "500" },
});
