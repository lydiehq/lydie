import { Pressable, StyleSheet, Text } from "react-native";

import { useOpenComments } from "@/core/threads-hooks";
import { useTheme } from "@/theme";

// Under a page's head while it has open comments, the way to all of them.
export function CommentsLine({ documentId, count }: { documentId: string; count: number }) {
  const open = useOpenComments();
  const { colors } = useTheme();
  if (count === 0) return null;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => open(documentId)}
      style={({ pressed }) => [styles.line, { opacity: pressed ? 0.6 : 1 }]}
    >
      <Text style={[styles.text, { color: colors.secondary }]}>
        {count === 1 ? "1 comment" : `${count} comments`}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  line: { minHeight: 44, justifyContent: "center", paddingHorizontal: 20 },
  text: { fontSize: 15 },
});
