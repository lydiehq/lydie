import type { ActorRef, Thread } from "@lydie/contract";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { Composer } from "@/components/threads/Composer";
import { useNames } from "@/core/collection-hooks";
import { ago } from "@/core/inbox-when";
import { useCore } from "@/core/react";
import { authorName, mayDelete } from "@/core/threads";
import type { ThreadAccess } from "@/core/threads";
import { toasts } from "@/core/toast";
import { useTheme } from "@/theme";

type Props = {
  thread: Thread;
  access: ThreadAccess;
  me: string | null;
  // Every reply, the field for another, and what can be done with it. Closed: the first message.
  isOpen: boolean;
  // Its passage is gone from the text.
  isUnplaced: boolean;
  onPress: () => void;
};

export function ThreadCard({ thread, access, me, isOpen, isUnplaced, onPress }: Props) {
  const { runtime } = useCore();
  const names = useNames();
  const { colors } = useTheme();
  const isResolved = thread.resolvedAt !== null;
  const replies = thread.replies.length;

  const resolve = () =>
    void runtime
      .execute("thread.resolve", { id: thread.id, resolved: !isResolved })
      .catch(alertFailure("The comment could not be changed"));
  const remove = (id: string, message: string) =>
    void runtime.execute("thread.delete", { id }).then(
      () =>
        toasts.show({
          message,
          action: {
            label: "Undo",
            run: () =>
              void runtime
                .execute("thread.restore", { id })
                .catch(alertFailure("The comment could not be brought back")),
          },
        }),
      alertFailure("The comment could not be deleted"),
    );

  return (
    <Pressable
      // Open, what is in it is pressed and read piece by piece.
      accessible={!isOpen}
      accessibilityRole="button"
      accessibilityLabel={`${authorName(thread.createdBy, names, me)}: ${thread.body}`}
      disabled={isOpen}
      onPress={onPress}
      style={({ pressed }) => [
        styles.card,
        { borderColor: colors.border, backgroundColor: pressed ? colors.rowPressed : undefined },
      ]}
    >
      {thread.anchor ? (
        <View style={[styles.passage, { borderColor: colors.outline }]}>
          <Text numberOfLines={2} style={[styles.small, { color: colors.secondary }]}>
            {thread.anchor.quote.replace(/\s+/g, " ")}
          </Text>
          {isUnplaced ? (
            <Text style={[styles.small, { color: colors.secondary }]}>No longer in the page</Text>
          ) : null}
        </View>
      ) : null}
      <Message
        by={thread.createdBy}
        at={thread.createdAt}
        body={thread.body}
        me={me}
        short={!isOpen}
      />
      {isOpen
        ? thread.replies.map((reply) => (
            <View key={reply.id}>
              <Message by={reply.createdBy} at={reply.createdAt} body={reply.body} me={me} />
              {mayDelete(reply, access, me) ? (
                <Action title="Delete reply" onPress={() => remove(reply.id, "Reply deleted")} />
              ) : null}
            </View>
          ))
        : null}
      {!isOpen && replies > 0 ? (
        <Text style={[styles.small, { color: colors.secondary }]}>
          {replies === 1 ? "1 reply" : `${replies} replies`}
        </Text>
      ) : null}
      {isOpen && access.comment ? (
        <>
          {isResolved ? null : (
            <Composer
              label="Reply"
              send="Reply"
              onSend={(body) => runtime.execute("thread.reply", { threadId: thread.id, body })}
            />
          )}
          <View style={styles.actions}>
            <Action title={isResolved ? "Reopen" : "Resolve"} onPress={resolve} />
            {mayDelete(thread, access, me) ? (
              <Action title="Delete" danger onPress={() => remove(thread.id, "Comment deleted")} />
            ) : null}
          </View>
        </>
      ) : null}
    </Pressable>
  );
}

type MessageProps = {
  by: ActorRef | null;
  at: string;
  body: string;
  me: string | null;
  short?: boolean;
};

function Message({ by, at, body, me, short = false }: MessageProps) {
  const { colors } = useTheme();
  const names = useNames();
  return (
    <View style={styles.message}>
      <View style={styles.who}>
        <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>
          {authorName(by, names, me)}
        </Text>
        <Text style={[styles.small, { color: colors.secondary }]}>{ago(at)}</Text>
      </View>
      <Text
        numberOfLines={short ? 3 : undefined}
        selectable={!short}
        style={[styles.body, { color: colors.text }]}
      >
        {body}
      </Text>
    </View>
  );
}

type ActionProps = { title: string; danger?: boolean; onPress: () => void };

function Action({ title, danger = false, onPress }: ActionProps) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      hitSlop={{ top: 6, bottom: 6, left: 8, right: 8 }}
      style={({ pressed }) => [styles.action, { opacity: pressed ? 0.6 : 1 }]}
    >
      <Text style={[styles.actionText, { color: danger ? colors.danger : colors.secondary }]}>
        {title}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: 10,
    padding: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    borderCurve: "continuous",
  },
  passage: { borderLeftWidth: 2, paddingLeft: 10, gap: 2 },
  message: { gap: 3 },
  who: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  name: { flexShrink: 1, fontSize: 15, fontWeight: "600" },
  body: { fontSize: 16, lineHeight: 22 },
  small: { fontSize: 14, lineHeight: 19 },
  actions: { flexDirection: "row", gap: 20 },
  action: { minHeight: 32, justifyContent: "center" },
  actionText: { fontSize: 15, fontWeight: "500" },
});
