import { Stack, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Alert, AppState, FlatList, Pressable, StyleSheet, Text, View } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { Icon } from "@/components/Icon";
import { ROW } from "@/components/RowSurface";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { useCore } from "@/core/react";
import { deleteForever, emptyTrash, listTrash, restoreItem } from "@/core/trash";
import type { TrashEntry } from "@/core/trash";
import { useTheme } from "@/theme";

// The hosted service empties its trash on its own; the notes on this phone stay until deleted.
const RETENTION_NOTICE = "Pages in the trash are deleted forever after 30\u00a0days.";

const failed = alertFailure("That did not work");

function confirmDelete(title: string, detail: string, label: string, onConfirm: () => void) {
  Alert.alert(title, detail, [
    { text: "Cancel", style: "cancel" },
    { text: label, style: "destructive", onPress: onConfirm },
  ]);
}

export default function TrashScreen() {
  const core = useCore();
  const { colors } = useTheme();
  const [entries, setEntries] = useState<readonly TrashEntry[] | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    listTrash(core).then(setEntries, failed);
  }, [core]);
  useFocusEffect(load);
  useEffect(() => {
    const foreground = AppState.addEventListener("change", (state) => {
      if (state === "active") load();
    });
    return () => foreground.remove();
  }, [load]);

  const act = (task: Promise<void>) => {
    setBusy(true);
    task.catch(failed).finally(() => {
      setBusy(false);
      load();
    });
  };
  const restore = (entry: TrashEntry) => act(restoreItem(core, entry));
  const count = entries?.length ?? 0;
  const canEmpty = count > 0 && entries!.every((entry) => entry.canDelete);

  useEffect(() => {
    if (entries)
      collectionProbeHooks()?.trash({
        ids: entries.map((entry) => entry.id),
        restore: (id) => {
          const entry = entries.find((each) => each.id === id);
          if (entry) restore(entry);
        },
      });
  });

  return (
    <>
      <Stack.Screen options={{ title: "Trash" }} />
      {canEmpty ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            disabled={busy}
            onPress={() =>
              confirmDelete(
                "Empty the trash?",
                `${count} item${count === 1 ? "" : "s"} will be deleted forever.`,
                "Empty trash",
                () => act(emptyTrash(core)),
              )
            }
          >
            Empty trash
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
      ) : null}
      <FlatList
        data={entries ?? []}
        keyExtractor={(entry) => `${entry.kind}:${entry.id}`}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          core.hosted && count > 0 ? (
            <Text style={[styles.notice, { color: colors.secondary }]}>{RETENTION_NOTICE}</Text>
          ) : null
        }
        renderItem={({ item }) => (
          <Entry
            entry={item}
            busy={busy}
            onRestore={() => restore(item)}
            onDelete={() =>
              confirmDelete(
                `Delete “${item.title || "Untitled"}” forever?`,
                "This cannot be undone.",
                "Delete forever",
                () => act(deleteForever(core, item)),
              )
            }
          />
        )}
        ListEmptyComponent={
          entries ? (
            <View style={styles.empty}>
              <Text style={[styles.emptyTitle, { color: colors.text }]}>The trash is empty</Text>
              <Text style={[styles.emptyText, { color: colors.secondary }]}>
                {core.hosted
                  ? RETENTION_NOTICE
                  : "Deleted documents stay here until you delete them forever."}
              </Text>
            </View>
          ) : null
        }
      />
    </>
  );
}

type EntryProps = {
  entry: TrashEntry;
  busy: boolean;
  onRestore: () => void;
  onDelete: () => void;
};

function Entry({ entry, busy, onRestore, onDelete }: EntryProps) {
  const { colors } = useTheme();
  const title = entry.title || "Untitled";
  const inside = entry.descendantCount > 0 ? `, with ${entry.descendantCount} inside` : "";
  return (
    <View style={styles.entry}>
      <View style={styles.text}>
        <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
          {title}
        </Text>
        <Text numberOfLines={1} style={[styles.detail, { color: colors.secondary }]}>
          Deleted{" "}
          {new Date(entry.deletedAt).toLocaleDateString(undefined, {
            month: "short",
            day: "numeric",
          })}
          {inside}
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
