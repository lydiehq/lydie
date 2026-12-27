import type { CommentsAction, CommentsThread } from "@lydie/contract/screens";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { Composer } from "@/components/threads/Composer";
import { useTheme } from "@/theme";

type Props = { thread: CommentsThread; dispatch: (action: CommentsAction) => void };

export function ThreadCard({ thread, dispatch }: Props) {
  const { colors } = useTheme();
  const { id, open, passage, passageGone, replies, replyCount, reply, resolve, canDelete } = thread;
  const remove = (comment: string) => dispatch({ type: "deleteComment", comment });
  return (
    <Pressable
      // Open, what is in it is pressed and read piece by piece.
      accessible={!open}
      accessibilityRole="button"
      accessibilityLabel={`${thread.by}: ${thread.text}`}
      disabled={open}
      onPress={() => dispatch({ type: "openThread", thread: id })}
      style={({ pressed }) => [
        styles.card,
        { borderColor: colors.border, backgroundColor: pressed ? colors.rowPressed : undefined },
      ]}
    >
      {passage ? (
        <View style={[styles.passage, { borderColor: colors.outline }]}>
          <Text numberOfLines={2} style={[styles.small, { color: colors.secondary }]}>
            {passage}
          </Text>
          {passageGone ? (
            <Text style={[styles.small, { color: colors.secondary }]}>No longer in the page</Text>
          ) : null}
        </View>
      ) : null}
      <Message message={thread} short={!open} />
      {replies.map((each) => (
        <View key={each.id}>
          <Message message={each} />
          {each.canDelete ? <Action title="Delete reply" onPress={() => remove(each.id)} /> : null}
        </View>
      ))}
      {replyCount ? (
        <Text style={[styles.small, { color: colors.secondary }]}>{replyCount}</Text>
      ) : null}
      {reply ? (
        <Composer
          field={reply}
          onType={(text) => dispatch({ type: "typeComment", thread: id, text })}
          onSend={() => dispatch({ type: "sendComment", thread: id })}
        />
      ) : null}
      {resolve || canDelete ? (
        <View style={styles.actions}>
          {resolve ? (
            <Action
              title={resolve}
              onPress={() => dispatch({ type: "resolveThread", thread: id })}
            />
          ) : null}
          {canDelete ? <Action title="Delete" danger onPress={() => remove(id)} /> : null}
        </View>
      ) : null}
    </Pressable>
  );
}

type MessageProps = {
  message: Pick<CommentsThread, "by" | "when" | "text">;
  short?: boolean;
};

function Message({ message: { by, when, text }, short = false }: MessageProps) {
  const { colors } = useTheme();
  return (
    <View style={styles.message}>
      <View style={styles.who}>
        <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>
          {by}
        </Text>
        <Text style={[styles.small, { color: colors.secondary }]}>{when}</Text>
      </View>
      <Text
        numberOfLines={short ? 3 : undefined}
        selectable={!short}
        style={[styles.body, { color: colors.text }]}
      >
        {text}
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
