import type { Thread } from "@lydie/contract";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { Skeleton } from "@/components/Skeleton";
import { Composer } from "@/components/threads/Composer";
import { ThreadCard } from "@/components/threads/ThreadCard";
import { useCore } from "@/core/react";
import { startThread } from "@/core/threads";
import { useMe, usePageComments } from "@/core/threads-hooks";
import { threadsView, useThreadsView } from "@/core/threads-view";
import { useTheme } from "@/theme";

type Props = {
  documentId: string;
  // The thread it opens with.
  thread: string | null;
  // It was opened to write a comment.
  isNew: boolean;
};

export function CommentsSheet({ documentId, thread, isNew }: Props) {
  const core = useCore();
  const me = useMe();
  const { colors } = useTheme();
  const { threads, access, isLoading } = usePageComments(documentId);
  const { draft, current, unplaced } = useThreadsView(documentId);
  const asked = threads.resolved.some(({ id }) => id === thread);
  const [showsResolved, setShowsResolved] = useState(false);
  const withResolved = showsResolved || asked;

  // The passage of the open one is marked in the text while the sheet is there.
  useEffect(() => {
    threadsView.set(documentId, { current: thread });
    return () => threadsView.set(documentId, { current: null, draft: null });
  }, [documentId, thread]);

  const card = (shown: Thread) => (
    <ThreadCard
      key={shown.id}
      thread={shown}
      access={access}
      me={me}
      isOpen={shown.id === current}
      isUnplaced={unplaced.includes(shown.id)}
      onPress={() => threadsView.set(documentId, { current: shown.id })}
    />
  );

  return (
    <ScrollView
      style={{ backgroundColor: colors.surface }}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
    >
      {access.comment ? (
        <View style={styles.new}>
          {draft ? (
            <Text
              numberOfLines={2}
              style={[styles.passage, { color: colors.secondary, borderColor: colors.outline }]}
            >
              {draft.quote.replace(/\s+/g, " ")}
            </Text>
          ) : null}
          <Composer
            label={draft ? "Add a comment" : "Comment on this page"}
            send="Comment"
            autoFocus={isNew}
            onSend={async (body) => {
              const made = await startThread(core, documentId, body, draft);
              threadsView.set(documentId, { draft: null, current: made.id });
            }}
          />
        </View>
      ) : null}
      {isLoading ? <Skeleton /> : null}
      {threads.open.map(card)}
      {!isLoading && threads.open.length === 0 ? (
        <Text style={[styles.empty, { color: colors.secondary }]}>No open comments</Text>
      ) : null}
      {threads.resolved.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: withResolved }}
          disabled={asked}
          onPress={() => setShowsResolved(!showsResolved)}
          style={({ pressed }) => [styles.resolved, { opacity: pressed ? 0.6 : 1 }]}
        >
          <Text style={[styles.heading, { color: colors.secondary }]}>
            {withResolved ? "Resolved" : `Show resolved (${threads.resolved.length})`}
          </Text>
        </Pressable>
      ) : null}
      {withResolved ? threads.resolved.map(card) : null}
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
