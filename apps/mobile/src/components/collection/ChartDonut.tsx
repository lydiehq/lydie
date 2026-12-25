import { StyleSheet, Text, View } from "react-native";

import { ringTicks } from "@/core/collection-chart";
import type { ChartMark } from "@/core/collection-chart";
import { useTheme } from "@/theme";

const SIZE = 200;
const BAND = 26;
const TICKS = 120;
// Wide enough at the outer edge to meet the next one.
const TICK = (Math.PI * SIZE) / TICKS + 0.75;

// A ring of thin marks round a centre: React Native draws no arcs without a native module.
export function ChartDonut({ marks, total }: { marks: readonly ChartMark[]; total: string }) {
  const { colors, marks: inks } = useTheme();
  const values = marks.map((mark) => Math.max(0, mark.value));
  const sum = values.reduce((a, b) => a + b, 0);
  return (
    <View style={styles.donut}>
      <View accessible accessibilityLabel={`Total: ${total}`} style={styles.ring}>
        {ringTicks(values, TICKS).map((of, i) => (
          <View
            key={i}
            style={[
              styles.tick,
              {
                backgroundColor: of === null ? colors.border : inks[marks[of]!.color],
                transform: [
                  { rotate: `${((i + 0.5) * 360) / TICKS}deg` },
                  { translateY: -(SIZE - BAND) / 2 },
                ],
              },
            ]}
          />
        ))}
        <View style={styles.centre}>
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            maxFontSizeMultiplier={1.4}
            style={[styles.total, { color: colors.text }]}
          >
            {total}
          </Text>
          <Text maxFontSizeMultiplier={1.4} style={[styles.caption, { color: colors.secondary }]}>
            Total
          </Text>
        </View>
      </View>
      <View style={styles.legend}>
        {marks.map((mark, i) => {
          const share = sum > 0 ? `${Math.round((values[i]! / sum) * 100)}%` : null;
          return (
            <View
              key={JSON.stringify(mark.key)}
              accessible
              accessibilityLabel={`${mark.label}: ${mark.text}${share ? `, ${share}` : ""}`}
              style={styles.entry}
            >
              <View style={[styles.swatch, { backgroundColor: inks[mark.color] }]} />
              <Text style={[styles.label, { color: colors.text }]}>{mark.label}</Text>
              <Text style={[styles.value, { color: colors.text }]}>{mark.text}</Text>
              {share ? (
                <Text style={[styles.share, { color: colors.secondary }]}>{share}</Text>
              ) : null}
            </View>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  donut: { gap: 24, paddingTop: 8 },
  ring: {
    width: SIZE,
    height: SIZE,
    alignSelf: "center",
    alignItems: "center",
    justifyContent: "center",
  },
  tick: {
    position: "absolute",
    left: (SIZE - TICK) / 2,
    top: (SIZE - BAND) / 2,
    width: TICK,
    height: BAND,
  },
  centre: { width: SIZE - 2 * BAND - 16, alignItems: "center" },
  total: { fontSize: 30, fontWeight: "600", fontVariant: ["tabular-nums"] },
  caption: { fontSize: 13 },
  legend: { gap: 12 },
  entry: { flexDirection: "row", alignItems: "baseline", gap: 10 },
  swatch: { width: 11, height: 11, borderRadius: 6 },
  label: { flex: 1, fontSize: 15 },
  value: { fontSize: 15, fontWeight: "600", fontVariant: ["tabular-nums"] },
  share: { minWidth: 40, fontSize: 15, textAlign: "right", fontVariant: ["tabular-nums"] },
});
