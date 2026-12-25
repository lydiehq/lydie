import { StyleSheet, Text } from "react-native";

import type { HostedBody } from "@/core/hosted-body";
import { useTheme } from "@/theme";

export type HostedEditorProps = {
  documentId: string;
  // Attach the native view's replica to it (AGENTS.md, "The editor of hosted pages").
  body: HostedBody;
  // Whether the text view takes input.
  editable: boolean;
};

// Stands in for the native editor until it is wired to `body`.
export function HostedEditor(_props: HostedEditorProps) {
  const { colors } = useTheme();
  return <Text style={[styles.text, { color: colors.secondary }]}>Connecting the editor</Text>;
}

const styles = StyleSheet.create({ text: { fontSize: 15, paddingHorizontal: 20 } });
