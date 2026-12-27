import type { TrashEffect, TrashState } from "@lydie/contract/screens";
import { Stack, useFocusEffect } from "expo-router";
import { useCallback, useEffect } from "react";
import { AppState, FlatList, Pressable, StyleSheet, Text, View } from "react-native";

import { askFirst, showToast, unhandled, useEffects } from "@/components/effects";
import { Icon } from "@/components/Icon";
import { ROW } from "@/components/RowSurface";
import { Wide } from "@/components/SearchResults";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { useTrash } from "@/core/page-hooks";
import { useTheme } from "@/theme";

export default function TrashScreen() {
  const { colors } = useTheme();
  const { state, screen } = useTrash();
  const { dispatch } = screen;
  const { phase, message, retry, detail, busy, canEmpty, entries } = state;

  const perform = (effect: TrashEffect) => {
    switch (effect.type) {
      case "confirm":
        askFirst(effect, dispatch);
        return;
      case "toast":
        showToast(effect);
        return;
      default:
        unhandled(effect);
    }
  };
  useEffects(screen, perform);

  useFocusEffect(useCallback(() => dispatch({ type: "refresh" }), [dispatch]));
  useEffect(() => {
    const foreground = AppState.addEventListener("change", (now) => {
      if (now === "active") dispatch({ type: "refresh" });
    });
    return () => foreground.remove();
  }, [dispatch]);

  useEffect(() => {
    if (phase !== "loading")
      collectionProbeHooks()?.trash({
        ids: entries.map((entry) => entry.id.replace(/^\w+:/, "")),
        restore: (id) => dispatch({ type: "restore", entry: `document:${id}` }),
      });
  });

  return (
    <>
      <Stack.Screen options={{ title: "Trash" }} />
      {canEmpty ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button disabled={busy} onPress={() => dispatch({ type: "empty" })}>
            Empty trash
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
      ) : null}
      <FlatList
        data={entries}
        keyExtractor={(entry) => entry.id}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          phase === "ready" && detail ? (
            <Text style={[styles.notice, { color: colors.secondary }]}>{detail}</Text>
          ) : null
        }
        renderItem={({ item }) => (
          <Entry
            entry={item}
            busy={busy}
            onRestore={() => dispatch({ type: "restore", entry: item.id })}
            onDelete={() => dispatch({ type: "delete", entry: item.id })}
          />
        )}
        ListEmptyComponent={
          message ? (
            <View style={styles.empty}>
              <Text style={[styles.emptyTitle, { color: colors.text }]}>{message}</Text>
              <Text style={[styles.emptyText, { color: colors.secondary }]}>{detail}</Text>
              {retry ? <Wide label={retry} onPress={() => dispatch({ type: "refresh" })} /> : null}
            </View>
          ) : null
        }
      />
    </>
  );
}

type EntryProps = {
  entry: TrashState["entries"][number];
  busy: boolean;
  onRestore: () => void;
  onDelete: () => void;
};

function Entry({ entry, busy, onRestore, onDelete }: EntryProps) {
  const { colors } = useTheme();
  const { title, detail } = entry;
  return (
    <View style={styles.entry}>
      <View style={styles.text}>
        <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
          {title}
        </Text>
        <Text numberOfLines={1} style={[styles.detail, { color: colors.secondary }]}>
          {detail}
        </Text>
      </View>
      {entry.canRestore ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Restore ${title}`}
          disabled={busy}
          onPress={onRestore}
          style={({ pressed }) => [
            styles.button,
            pressed && { backgroundColor: colors.rowPressed },
            busy && styles.dimmed,
          ]}
        >
          <Text style={[styles.restore, { color: colors.text }]}>Restore</Text>
        </Pressable>
      ) : null}
      {entry.canDelete ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Delete ${title} forever`}
          disabled={busy}
          onPress={onDelete}
          style={({ pressed }) => [
            styles.button,
            pressed && { backgroundColor: colors.rowPressed },
            busy && styles.dimmed,
          ]}
        >
          <Icon name={{ ios: "trash", android: "delete" }} size={18} color={colors.secondary} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: ROW.inset, paddingBottom: 48 },
  notice: { fontSize: 13, paddingHorizontal: ROW.pad, paddingVertical: 8 },
  entry: {
    minHeight: 60,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: ROW.pad,
    marginBottom: ROW.space,
  },
  text: { flex: 1, gap: 2, paddingVertical: 8 },
  title: { fontSize: 17 },
  detail: { fontSize: 13 },
  button: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
    borderRadius: ROW.radius,
    borderCurve: "continuous",
  },
  restore: { fontSize: 15, fontWeight: "600" },
  dimmed: { opacity: 0.4 },
  empty: { alignItems: "center", gap: 6, marginTop: 48, paddingHorizontal: 32 },
  emptyTitle: { fontSize: 17, fontWeight: "600" },
  emptyText: { fontSize: 15, lineHeight: 20, textAlign: "center" },
});
