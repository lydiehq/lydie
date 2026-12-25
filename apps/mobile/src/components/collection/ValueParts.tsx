import { StyleSheet, Text, View } from "react-native";

import type { RowValue } from "@/core/collection-row";
import { useTheme } from "@/theme";

type Props = { parts: readonly RowValue[]; size?: number };

// Values in one line, options as chips: what does not fit is cut at the edge.
export function ValueParts({ parts, size = 13 }: Props) {
  const { colors, options } = useTheme();
  const text = { fontSize: size, lineHeight: size + 5 };
  return (
    <View style={styles.parts}>
      {parts.map(({ key, text: words, color }) => (
        <Text
          key={key}
          numberOfLines={1}
          style={[
            text,
            color
              ? [styles.chip, { backgroundColor: options[color].fill, color: options[color].text }]
              : [styles.plain, { color: colors.secondary }],
          ]}
        >
          {words}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  parts: { flexDirection: "row", alignItems: "center", gap: 8, overflow: "hidden" },
  plain: { flexShrink: 0, maxWidth: 220 },
  chip: { paddingHorizontal: 7, paddingVertical: 1, borderRadius: 5, overflow: "hidden" },
});
