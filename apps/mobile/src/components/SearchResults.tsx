import { useEffect, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";

import { PageMark } from "@/components/PageMark";
import { PageMenu } from "@/components/PageMenu";
import { findPages, pagesToJumpTo, placeLine } from "@/core/find-pages";
import type { FoundPage } from "@/core/find-pages";
import { useCore } from "@/core/react";
import { useTheme } from "@/theme";

const ON_SCREEN = 5;
const SETTLED_MS = 500;

type Props = {
  // Empty before anything is typed: the pages to jump back to.
  text: string;
  onPrepare: (id: string) => void;
  onOpen: (id: string) => void;
  onCreate: (title: string) => void;
};

export function SearchResults({ text, onPrepare, onOpen, onCreate }: Props) {
  const core = useCore();
  const { colors } = useTheme();
  const [found, setFound] = useState<{ text: string; pages: FoundPage[] } | null>(null);

  useEffect(() => {
    let stale = false;
    const show = (pages: FoundPage[]) => {
      if (!stale) setFound({ text, pages });
    };
    const finding = text ? findPages(core, text, show) : pagesToJumpTo(core).then(show);
    finding.catch((error: unknown) => {
      console.error("Search failed", error);
      show([]);
    });
    return () => {
      stale = true;
    };
  }, [core, text]);

  // What stands above the keyboard, once the person has stopped typing.
  useEffect(() => {
    if (!core.hosted || !found) return;
    const ids = found.pages.filter((page) => !page.collection).slice(0, ON_SCREEN);
    const timer = setTimeout(() => core.hosted?.prefetch(ids.map(({ id }) => id)), SETTLED_MS);
    return () => clearTimeout(timer);
  }, [core.hosted, found]);

  return (
    <FlatList
      // The last results stay while the next ones are read, so the list does not blink.
      data={found?.pages ?? []}
      keyExtractor={(page) => page.id}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      // Without a word typed, the list goes with the keyboard: a scroll must not take it away.
      keyboardDismissMode={text ? "on-drag" : "none"}
      ListHeaderComponent={
        found?.text === "" && found.pages.length > 0 ? (
          <Text accessibilityRole="header" style={[styles.heading, { color: colors.secondary }]}>
            Jump back in
          </Text>
        ) : null
      }
      renderItem={({ item }) => (
        <PageMenu page={item} label={spoken(item)}>
          {(onHold) => (
            <Hit
              page={item}
              onPrepare={(id) => {
                onHold();
                onPrepare(id);
              }}
              onOpen={onOpen}
            />
          )}
        </PageMenu>
      )}
      ListEmptyComponent={
        text && found?.text === text ? (
          <View style={styles.empty}>
            <Text style={[styles.emptyText, { color: colors.secondary }]}>
              No pages match “{text}”
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => onCreate(text)}
              style={({ pressed }) => [
                styles.create,
                { borderColor: colors.outline },
                pressed && { backgroundColor: colors.pressed },
              ]}
            >
              <Text numberOfLines={1} style={[styles.createText, { color: colors.text }]}>
                New page “{text}”
              </Text>
            </Pressable>
          </View>
        ) : null
      }
    />
  );
}

type HitProps = {
  page: FoundPage;
  onPrepare: (id: string) => void;
  onOpen: (id: string) => void;
};

export function Hit({ page, onPrepare, onOpen }: HitProps) {
  const { colors } = useTheme();
  const where = page.place ? placeLine(page.place) : "";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={spoken(page)}
      onPressIn={() => onPrepare(page.id)}
      onPress={() => onOpen(page.id)}
      style={({ pressed }) => [
        styles.hit,
        // A held row is lifted off the list and needs its own ground.
        { backgroundColor: pressed ? colors.pressed : colors.surface },
      ]}
    >
      <PageMark properties={page.properties} collection={page.collection} />
      <View style={styles.words}>
        <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
          {page.title}
        </Text>
        {where ? (
          // The nearest page says most, so a long way is cut at its start.
          <Text
            numberOfLines={1}
            ellipsizeMode="head"
            style={[styles.where, { color: colors.secondary }]}
          >
            {where}
          </Text>
        ) : null}
        {says(page) ? <Snippet text={page.snippet} /> : null}
      </View>
    </Pressable>
  );
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const plainSnippet = (text: string) => oneLine(text.replace(/<\/?mark>/g, ""));

// Where only the title matched, the snippet is the title again.
function says({ title, snippet }: FoundPage): boolean {
  const plain = plainSnippet(snippet);
  return plain !== "" && plain !== oneLine(title);
}

function spoken(page: FoundPage): string {
  const { title, place } = page;
  const where = place ? placeLine(place) : "";
  return [title, where && `in ${where}`, says(page) && plainSnippet(page.snippet)]
    .filter(Boolean)
    .join(", ");
}

// The store marks what matched with <mark></mark>.
function Snippet({ text }: { text: string }) {
  const { colors } = useTheme();
  const plain = oneLine(text);
  return (
    <Text numberOfLines={2} style={[styles.snippet, { color: colors.secondary }]}>
      {plain.split(/<\/?mark>/).map((part, i) =>
        i % 2 === 1 ? (
          // oxlint-disable-next-line react/no-array-index-key -- the parts of one string
          <Text key={i} style={{ color: colors.text, fontWeight: "600" }}>
            {part}
          </Text>
        ) : (
          part
        ),
      )}
    </Text>
  );
}

const styles = StyleSheet.create({
  heading: { fontSize: 14, fontWeight: "600", paddingHorizontal: 20, paddingVertical: 10 },
  hit: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    paddingHorizontal: 20,
    paddingVertical: 9,
  },
  words: { flex: 1, gap: 2 },
  title: { fontSize: 17 },
  where: { fontSize: 13 },
  snippet: { fontSize: 14, lineHeight: 19 },
  empty: { alignItems: "center", gap: 16, marginTop: 48, paddingHorizontal: 20 },
  emptyText: { fontSize: 15, textAlign: "center" },
  create: {
    minHeight: 44,
    maxWidth: "100%",
    justifyContent: "center",
    paddingHorizontal: 16,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  createText: { fontSize: 16, fontWeight: "500" },
});
