import { StyleSheet, Text, View } from "react-native";

import type { ChartMark } from "@/core/collection-chart";
import { useTheme } from "@/theme";

// The name above its bar, so both have the whole width at any text size.
export function ChartBars({ marks }: { marks: readonly ChartMark[] }) {
  const { colors, marks: inks } = useTheme();
  const most = Math.max(...marks.map((mark) => mark.value), 0);
  return (
    <View style={styles.bars}>
      {marks.map((mark) => (
        <View
          key={JSON.stringify(mark.key)}
          accessible
          accessibilityLabel={`${mark.label}: ${mark.text}`}
          style={styles.bar}
        >
          <View style={styles.words}>
            <Text maxFontSizeMultiplier={2} style={[styles.label, { color: colors.text }]}>
              {mark.label}
            </Text>
            <Text maxFontSizeMultiplier={2} style={[styles.value, { color: colors.text }]}>
              {mark.text}
            </Text>
          </View>
          <View style={[styles.track, { backgroundColor: colors.pressed }]}>
            <View
              style={[
                styles.fill,
                {
                  width: `${most > 0 ? Math.max(0, (mark.value / most) * 100) : 0}%`,
                  minWidth: mark.value > 0 ? 4 : 0,
                  backgroundColor: inks[mark.color],
                },
              ]}
            />
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  bars: { gap: 14 },
  bar: { gap: 5 },
  words: { flexDirection: "row", alignItems: "baseline", gap: 12 },
  label: { flex: 1, fontSize: 15 },
  value: { fontSize: 15, fontWeight: "600", fontVariant: ["tabular-nums"] },
  track: { height: 14, borderRadius: 4, overflow: "hidden" },
  fill: { height: 14, borderRadius: 4 },
});
