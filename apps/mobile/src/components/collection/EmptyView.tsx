import { StyleSheet, Text } from "react-native";

import { useTheme } from "@/theme";

export function EmptyView({ message }: { message: string | null }) {
  const { colors } = useTheme();
  return <Text style={[styles.empty, { color: colors.secondary }]}>{message}</Text>;
}

const styles = StyleSheet.create({
  empty: {
    fontSize: 15,
    lineHeight: 20,
    textAlign: "center",
    marginTop: 40,
    paddingHorizontal: 20,
  },
});
