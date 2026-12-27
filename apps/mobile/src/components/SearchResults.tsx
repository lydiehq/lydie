import type { SearchHit } from "@lydie/contract";
import { useEffect, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";

import { useCore } from "@/core/react";
import { useTheme } from "@/theme";

type Props = { text: string; onPrepare: (id: string) => void; onOpen: (id: string) => void };

export function SearchResults({ text, onPrepare, onOpen }: Props) {
  const { store, workspaceId } = useCore();
  const { colors } = useTheme();
  const [found, setFound] = useState<{ text: string; hits: SearchHit[] } | null>(null);

  useEffect(() => {
    let stale = false;
    store.search(workspaceId, text, { limit: 50 }).then(
      (hits) => {
        if (!stale) setFound({ text, hits });
      },
      (error: unknown) => {
        console.error("Search failed", error);
        if (!stale) setFound({ text, hits: [] });
      },
    );
    return () => {
      stale = true;
    };
  }, [store, workspaceId, text]);

  return (
    <FlatList
      // The last results stay while the next ones are read, so the list does not blink.
      data={found?.hits ?? []}
      keyExtractor={(hit) => hit.id}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      renderItem={({ item }) => (
        <Pressable
          accessibilityRole="button"
          onPressIn={() => onPrepare(item.id)}
          onPress={() => onOpen(item.id)}
          style={({ pressed }) => [styles.hit, pressed && { backgroundColor: colors.pressed }]}
        >
          <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
            {item.title}
          </Text>
          <Snippet text={item.snippet} />
        </Pressable>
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

// The store marks what matched with <mark></mark>.
function Snippet({ text }: { text: string }) {
  const { colors } = useTheme();
  const plain = text.replace(/\s+/g, " ").trim();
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
