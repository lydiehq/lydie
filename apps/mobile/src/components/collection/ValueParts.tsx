import type { Color } from "@lydie/contract";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { useTheme } from "@/theme";

type Part = { key: string; text: string; color?: Color | null; page?: boolean };

type Props = {
  parts: readonly Part[];
  size?: number;
  // On as many lines as they need. Otherwise one, without the values that do not fit whole.
  wrap?: boolean;
  // They are what the row is about, not a note under its title.
  strong?: boolean;
};

export function ValueParts({ parts, size = 13, wrap = false, strong = false }: Props) {
  const { colors, options } = useTheme();
  const { fontScale } = useWindowDimensions();
  const text = { fontSize: size, lineHeight: size + 5 };
  // They wrap here too: what goes to a second line is outside the height.
  const line = { height: Math.ceil(text.lineHeight * fontScale) + 2 * CHIP_PADDING };
  return (
    <View style={[styles.parts, wrap ? styles.lines : line]}>
      {parts.map(({ key, text: words, color, page }) => (
        <Text
          key={key}
          numberOfLines={1}
          style={[
            text,
            styles.part,
            color
              ? [styles.chip, { backgroundColor: options[color].fill, color: options[color].text }]
              : page
                ? [styles.chip, { backgroundColor: colors.pressed, color: colors.text }]
                : [!wrap && styles.plain, { color: strong ? colors.text : colors.secondary }],
          ]}
        >
          {words}
        </Text>
      ))}
    </View>
  );
}

const CHIP_PADDING = 1;

const styles = StyleSheet.create({
  parts: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    alignContent: "flex-start",
    columnGap: 6,
    rowGap: 6,
    overflow: "hidden",
  },
  lines: { flexShrink: 1, paddingVertical: 4 },
  part: { maxWidth: "100%" },
  plain: { maxWidth: 220 },
  chip: {
    paddingHorizontal: 7,
    paddingVertical: CHIP_PADDING,
    borderRadius: 5,
    overflow: "hidden",
  },
});
