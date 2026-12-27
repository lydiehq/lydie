import { ScrollView, StyleSheet, Text } from "react-native";

import { useTheme } from "@/theme";

type Props = { error: unknown };

// Nothing was deleted or reset: the notes are still in the database.
export function OpenFailed({ error }: Props) {
  const { colors } = useTheme();
  return (
    <ScrollView
      style={{ backgroundColor: colors.surface }}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
    >
      <Text style={[styles.title, { color: colors.text }]}>Your notes could not be opened</Text>
      <Text selectable style={[styles.text, { color: colors.secondary }]}>
        They are still on this device. {error instanceof Error ? error.message : String(error)}
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { flexGrow: 1, justifyContent: "center", padding: 32, gap: 8 },
  title: { fontSize: 20, fontWeight: "600", textAlign: "center" },
  text: { fontSize: 15, lineHeight: 21, textAlign: "center" },
});
