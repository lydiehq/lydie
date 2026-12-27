import { StyleSheet, Text } from "react-native";

import { useTheme } from "@/theme";

type Props = {
  error?: Error;
  search: string;
  // Filtered by the person looking at it.
  edited: boolean;
};

export function EmptyView({ error, search, edited }: Props) {
  const { colors } = useTheme();
  return (
    <Text style={[styles.empty, { color: colors.secondary }]}>
      {error
        ? `This view could not be read. ${error.message}`
        : search
          ? `No pages match “${search}”`
          : edited
            ? "No pages match your filter"
            : "No pages in this view"}
    </Text>
  );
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
