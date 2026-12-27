import type { InboxState } from "@lydie/contract/screens";
import { StyleSheet, Text, View } from "react-native";

import { RowSurface } from "@/components/RowSurface";
import { useTheme } from "@/theme";

type Props = {
  item: InboxState["items"][number];
  onPrepare: () => void;
  onOpen: () => void;
};

export function InboxRow({ item: { title, text, when, read }, onPrepare, onOpen }: Props) {
  const { colors } = useTheme();
  return (
    <RowSurface
      accessibilityLabel={[read ? "" : "Unread", title, text, when].filter(Boolean).join(", ")}
      onPressIn={onPrepare}
      onPress={onOpen}
      style={styles.row}
    >
      <View style={[styles.dot, { backgroundColor: read ? "transparent" : colors.danger }]} />
      <View style={styles.words}>
        <Text
          numberOfLines={2}
          style={[styles.says, { color: colors.text, fontWeight: read ? "400" : "600" }]}
        >
          {title}
        </Text>
        {text ? (
          <Text numberOfLines={2} style={[styles.text, { color: colors.secondary }]}>
            {text}
          </Text>
        ) : null}
      </View>
      <Text style={[styles.when, { color: colors.secondary }]}>{when}</Text>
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
