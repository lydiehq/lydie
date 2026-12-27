import { StyleSheet, Text, View } from "react-native";

import { RowSurface } from "@/components/RowSurface";
import type { InboxItem } from "@/core/inbox";
import { ago } from "@/core/inbox-when";
import { authorName } from "@/core/threads";
import { useTheme } from "@/theme";

type Props = {
  item: InboxItem;
  names: ReadonlyMap<string, string>;
  me: string | null;
  onPrepare: () => void;
  onOpen: () => void;
};

function whatHappened(item: InboxItem, who: string, title: string): string {
  switch (item.kind) {
    case "comment":
      return `${who} commented on ${title}`;
    case "reply":
      return `${who} replied on ${title}`;
    // By whom is only a guess: whoever changed the row last.
    case "assigned":
      return `You are ${item.property} on ${title}`;
  }
}

export function InboxRow({ item, names, me, onPrepare, onOpen }: Props) {
  const { colors } = useTheme();
  const says = whatHappened(item, authorName(item.by, names, me), item.title || "Untitled");
  const text = item.kind === "assigned" ? "" : item.text.replace(/\s+/g, " ");
  return (
    <RowSurface
      accessibilityLabel={[item.isRead ? "" : "Unread", says, text, ago(item.at)]
        .filter(Boolean)
        .join(", ")}
      onPressIn={onPrepare}
      onPress={onOpen}
      style={styles.row}
    >
      <View
        style={[styles.dot, { backgroundColor: item.isRead ? "transparent" : colors.danger }]}
      />
      <View style={styles.words}>
        <Text
          numberOfLines={2}
          style={[styles.says, { color: colors.text, fontWeight: item.isRead ? "400" : "600" }]}
        >
          {says}
        </Text>
        {text ? (
          <Text numberOfLines={2} style={[styles.text, { color: colors.secondary }]}>
            {text}
          </Text>
        ) : null}
      </View>
      <Text style={[styles.when, { color: colors.secondary }]}>{ago(item.at)}</Text>
    </RowSurface>
  );
}

const styles = StyleSheet.create({
  row: { alignItems: "flex-start", paddingVertical: 10 },
  dot: { width: 8, height: 8, borderRadius: 4, marginTop: 7 },
  words: { flex: 1, gap: 2 },
  says: { fontSize: 16, lineHeight: 21 },
  text: { fontSize: 14, lineHeight: 19 },
  when: { fontSize: 13, lineHeight: 21 },
});
