import type { SearchHit } from "@lydie/contract";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useCore } from "@/core/react";
import { useTheme } from "@/theme";

import { probeHooks } from "./plume-probe-hooks";
import { filterSlashItems, wikiLinkTo } from "./typeahead";
import type { Typeahead } from "./typeahead";

type Props = {
  typeahead: Typeahead;
  // What was picked, as the engine command that replaces the typed `[[query` or `/query`.
  onPick: (command: string, args: Record<string, unknown> | null) => void;
};

const ROWS = 5;

// Above the keyboard while `[[` or `/` is being typed in the native editor: pages to link to, or
// the kinds of block. A row is picked with a tap; typing on narrows the list.
export function TypeaheadList({ typeahead, onPick }: Props) {
  const { store, workspaceId } = useCore();
  const { colors } = useTheme();
  const [pages, setPages] = useState<{ query: string; hits: SearchHit[] } | null>(null);
  const { trigger, query } = typeahead;

  useEffect(() => {
    if (trigger !== "[[" || !query.trim()) return;
    let stale = false;
    store.search(workspaceId, query, { limit: ROWS }).then(
      (hits) => {
        if (!stale) setPages({ query, hits });
      },
      (error: unknown) => {
        console.error("Search failed", error);
        if (!stale) setPages({ query, hits: [] });
      },
    );
    return () => {
      stale = true;
    };
  }, [store, workspaceId, trigger, query]);

  const rows =
    trigger === "/"
      ? filterSlashItems(query)
          .slice(0, ROWS)
          .map((item) => ({
            key: item.id,
            title: item.title,
            pick: () => onPick(item.command, item.args),
          }))
      : query.trim()
        ? (pages?.hits ?? []).map((hit) => {
            const { command, args } = wikiLinkTo(hit.title);
            return { key: hit.id, title: hit.title, pick: () => onPick(command, args) };
          })
        : [];
  useEffect(() => {
    probeHooks()?.rows(rows.map(({ title, pick }) => ({ title, pick })));
  });

  const hint =
    trigger === "[["
      ? query.trim()
        ? pages?.query === query && rows.length === 0
          ? `No pages match “${query}”`
          : null
        : "Type to find a page"
      : rows.length === 0
        ? `No blocks match “${query}”`
        : null;

  return (
    <View
      accessibilityLabel={trigger === "/" ? "Blocks" : "Pages"}
      style={[styles.list, { backgroundColor: colors.surface, borderTopColor: colors.border }]}
    >
      {rows.map((row) => (
        <Pressable
          key={row.key}
          accessibilityRole="button"
          onPress={row.pick}
          style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.pressed }]}
        >
          <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
            {row.title}
          </Text>
        </Pressable>
      ))}
      {hint ? <Text style={[styles.hint, { color: colors.secondary }]}>{hint}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 4 },
  row: { paddingHorizontal: 20, paddingVertical: 10 },
  title: { fontSize: 16 },
  hint: { fontSize: 15, paddingHorizontal: 20, paddingVertical: 10 },
});
