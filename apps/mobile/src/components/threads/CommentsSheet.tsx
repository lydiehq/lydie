import type { CommentsEffect, CommentsThread } from "@lydie/contract/screens";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { showToast, unhandled, useEffects } from "@/components/effects";
import { Skeleton } from "@/components/Skeleton";
import { Composer } from "@/components/threads/Composer";
import { ThreadCard } from "@/components/threads/ThreadCard";
import { useComments } from "@/core/page-hooks";
import { toasts } from "@/core/toast";
import { useTheme } from "@/theme";

type Props = {
  documentId: string;
  // The thread it opens with.
  thread: string | null;
  // It was opened to write a comment.
  isNew: boolean;
};

export function CommentsSheet({ documentId, thread, isNew }: Props) {
  const { colors } = useTheme();
  const { state, screen } = useComments({ page: documentId, ...(thread ? { thread } : {}) });
  const { dispatch } = screen;
  const { phase, passage, compose, threads, message, resolved } = state;

  const perform = (effect: CommentsEffect) => {
    switch (effect.type) {
      case "deleted": {
        const { comment } = effect;
        toasts.show({
          message: effect.message,
          action: { label: effect.undo, run: () => dispatch({ type: "undoDelete", comment }) },
        });
        return;
      }
      case "toast":
        showToast(effect);
        return;
      default:
        unhandled(effect);
    }
  };
  useEffects(screen, perform, ["deleted"]);

  const card = (each: CommentsThread) => (
    <ThreadCard key={each.id} thread={each} dispatch={dispatch} />
  );

  return (
    <ScrollView
      style={{ backgroundColor: colors.surface }}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
    >
      {compose ? (
        <View style={styles.new}>
          {passage ? (
            <Text
              numberOfLines={2}
              style={[styles.passage, { color: colors.secondary, borderColor: colors.outline }]}
            >
              {passage}
            </Text>
          ) : null}
          <Composer
            field={compose}
            autoFocus={isNew}
            onType={(text) => dispatch({ type: "typeComment", text })}
            onSend={() => dispatch({ type: "sendComment" })}
          />
        </View>
      ) : null}
      {phase === "loading" ? <Skeleton /> : null}
      {threads.map(card)}
      {message ? <Text style={[styles.empty, { color: colors.secondary }]}>{message}</Text> : null}
      {resolved ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: resolved.shown }}
          disabled={!resolved.canToggle}
          onPress={() => dispatch({ type: "toggleResolved" })}
          style={({ pressed }) => [styles.resolved, { opacity: pressed ? 0.6 : 1 }]}
        >
          <Text style={[styles.heading, { color: colors.secondary }]}>{resolved.label}</Text>
        </Pressable>
      ) : null}
      {resolved?.threads.map(card)}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48, gap: 12 },
  new: { gap: 10 },
  passage: { borderLeftWidth: 2, paddingLeft: 10, fontSize: 14, lineHeight: 19 },
  empty: { fontSize: 15, textAlign: "center", paddingVertical: 20 },
  resolved: { minHeight: 44, justifyContent: "center" },
  heading: { fontSize: 14, fontWeight: "600" },
});
