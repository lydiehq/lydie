import { useEffect, useSyncExternalStore } from "react";
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { useCore } from "@/core/react";
import { undoNotice } from "@/core/undo-notice";
import { useTheme } from "@/theme";

// Room for the toolbar at the bottom of the lists.
const ABOVE_TOOLBAR = 60;

export function UndoBar() {
  const core = useCore();
  const safe = useSafeAreaInsets();
  const { colors } = useTheme();
  const notice = useSyncExternalStore(undoNotice.subscribe, undoNotice.getSnapshot);
  const current = notice?.owner === core ? notice : null;
  useEffect(() => {
    if (!current) return;
    AccessibilityInfo.announceForAccessibility(current.text);
    collectionProbeHooks()?.undo(current.undo);
  }, [current]);
  if (!current) return null;
  return (
    <View pointerEvents="box-none" style={[styles.place, { bottom: safe.bottom + ABOVE_TOOLBAR }]}>
      <View style={[styles.bar, { backgroundColor: colors.text }]}>
        <Text numberOfLines={1} style={[styles.text, { color: colors.surface }]}>
          {current.text}
        </Text>
        <Pressable
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => {
            undoNotice.dismiss();
            current.undo();
          }}
          style={({ pressed }) => [styles.undo, pressed && styles.pressed]}
        >
          <Text style={[styles.undoText, { color: colors.surface }]}>Undo</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  place: { position: "absolute", left: 16, right: 16, alignItems: "center" },
  bar: {
    minHeight: 48,
    maxWidth: 480,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 14,
    paddingLeft: 16,
  },
  text: { flexShrink: 1, fontSize: 15 },
  undo: { minHeight: 48, justifyContent: "center", paddingHorizontal: 16 },
  undoText: { fontSize: 15, fontWeight: "700" },
  pressed: { opacity: 0.6 },
});
