import { ScrollView, StyleSheet, Text } from "react-native";

import { FormButton } from "@/components/FormControls";
import { useTheme } from "@/theme";

// `onLocal`: a hosted workspace failed, and the notes on this phone can still open.
type Props = { error: unknown; onLocal?: () => void };

// Nothing was deleted or reset: the notes are still in the database.
export function OpenFailed({ error, onLocal }: Props) {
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
      {onLocal ? <FormButton title="Open the notes on this phone" onPress={onLocal} /> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { flexGrow: 1, justifyContent: "center", padding: 32, gap: 8 },
  title: { fontSize: 20, fontWeight: "600", textAlign: "center" },
  text: { fontSize: 15, lineHeight: 21, textAlign: "center" },
});
