import type { SearchHit } from "@lydie/contract";
import { queries } from "@lydie/store";
import type { Store } from "@lydie/store";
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

// A page found, and where it lives: pages can share a title.
type Hit = SearchHit & { place: string };

async function placed(store: Store, hit: SearchHit): Promise<Hit> {
  const [found] = await store.query(queries.getDoc(hit.id, { includeBody: false }));
  const parentId = found?.document.parentId;
  if (!parentId) return { ...hit, place: "At the top" };
  const [parent] = await store.query(queries.getDoc(parentId, { includeBody: false }));
  return { ...hit, place: `In ${parent?.document.title || "Untitled"}` };
}

// Above the keyboard while `[[` or `/` is being typed in the native editor: pages to link to, or
// the kinds of block. A row is picked with a tap; typing on narrows the list.
export function TypeaheadList({ typeahead, onPick }: Props) {
  const { store, workspaceId } = useCore();
  const { colors } = useTheme();
  const [pages, setPages] = useState<{ query: string; hits: Hit[] } | null>(null);
  const { trigger, query } = typeahead;

  useEffect(() => {
    if (trigger !== "[[" || !query.trim()) return;
    let stale = false;
    store
      .search(workspaceId, query, { limit: ROWS })
      .then((hits) => Promise.all(hits.map((hit) => placed(store, hit))))
      .then(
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
            place: null as string | null,
            pick: () => onPick(item.command, item.args),
          }))
      : query.trim()
        ? (pages?.hits ?? []).map((hit) => {
            const { command, args } = wikiLinkTo(hit.title);
            return {
              key: hit.id,
              title: hit.title,
              place: hit.place,
              pick: () => onPick(command, args),
            };
          })
        : [];
  useEffect(() => {
    probeHooks()?.rows(rows.map(({ title, place, pick }) => ({ title, place, pick })));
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
          {row.place ? (
            <Text numberOfLines={1} style={[styles.place, { color: colors.secondary }]}>
              {row.place}
            </Text>
          ) : null}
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
  place: { fontSize: 13, marginTop: 1 },
  hint: { fontSize: 15, paddingHorizontal: 20, paddingVertical: 10 },
});
