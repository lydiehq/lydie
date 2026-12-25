import type { SearchHit } from "@lydie/contract";
import { useEffect, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";

import { PageMenu } from "@/components/PageMenu";
import { searchPages } from "@/core/pages";
import { useCore } from "@/core/react";
import { useTheme } from "@/theme";

type Props = { text: string; onPrepare: (id: string) => void; onOpen: (id: string) => void };

export function SearchResults({ text, onPrepare, onOpen }: Props) {
  const core = useCore();
  const { colors } = useTheme();
  const [found, setFound] = useState<{ text: string; hits: SearchHit[] } | null>(null);

  useEffect(() => {
    let stale = false;
    searchPages(core, text, (hits) => {
      if (!stale) setFound({ text, hits });
    }).catch((error: unknown) => {
      console.error("Search failed", error);
      if (!stale) setFound({ text, hits: [] });
    });
    return () => {
      stale = true;
    };
  }, [core, text]);

  return (
    <FlatList
      // The last results stay while the next ones are read, so the list does not blink.
      data={found?.hits ?? []}
      keyExtractor={(hit) => hit.id}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      renderItem={({ item }) => (
        <PageMenu page={item} label={[item.title, plainSnippet(item.snippet)].join(", ")}>
          {(onHold) => (
            <Hit
              hit={item}
              onPrepare={(id) => {
                onHold();
                onPrepare(id);
              }}
              onOpen={onOpen}
            />
          )}
        </PageMenu>
      )}
      ItemSeparatorComponent={() => (
        <View style={[styles.separator, { backgroundColor: colors.border }]} />
      )}
      ListEmptyComponent={
        found?.text === text ? (
          <Text style={[styles.empty, { color: colors.secondary }]}>No pages match “{text}”</Text>
        ) : null
      }
    />
  );
}

type HitProps = { hit: SearchHit; onPrepare: (id: string) => void; onOpen: (id: string) => void };

function Hit({ hit, onPrepare, onOpen }: HitProps) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPressIn={() => onPrepare(hit.id)}
      onPress={() => onOpen(hit.id)}
      style={({ pressed }) => [
        styles.hit,
        // A held row is lifted off the list and needs its own ground.
        { backgroundColor: pressed ? colors.pressed : colors.surface },
      ]}
    >
      <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
        {hit.title}
      </Text>
      <Snippet text={hit.snippet} />
    </Pressable>
  );
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const plainSnippet = (text: string) => oneLine(text.replace(/<\/?mark>/g, ""));

// The store marks what matched with <mark></mark>.
function Snippet({ text }: { text: string }) {
  const { colors } = useTheme();
  const plain = oneLine(text);
  if (!plain) return null;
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
  hit: { paddingHorizontal: 20, paddingVertical: 11, gap: 3 },
  title: { fontSize: 17 },
  snippet: { fontSize: 15, lineHeight: 20 },
  separator: { height: StyleSheet.hairlineWidth, marginLeft: 20 },
  empty: { fontSize: 15, textAlign: "center", marginTop: 48, paddingHorizontal: 20 },
});
