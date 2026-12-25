import { axisLabel } from "@lydie/contract/collection";
import { StyleSheet, Text, View } from "react-native";

import type { ChartMark } from "@/core/collection-chart";
import { useTheme } from "@/theme";

export const PLOT_HEIGHT = 220;
// The plot has a fixed size, so its labels stop growing before they meet.
export const LABEL_SCALE = 1.5;

export const labelScale = (fontScale: number) => Math.min(fontScale, LABEL_SCALE);
export const axisWidth = (fontScale: number) => Math.round(42 * labelScale(fontScale));

export type Range = { bottom: number; top: number; step: number };

// Where a value is in the plot, from its top.
export const plotY = ({ bottom, top }: Range, value: number) =>
  PLOT_HEIGHT * (1 - (value - bottom) / (top - bottom));

export function ChartAxis({ range, fontScale }: { range: Range; fontScale: number }) {
  const { colors } = useTheme();
  const { bottom, top, step } = range;
  // Counted in steps, not added up, so 0.1 + 0.2 does not print as 0.30000000000000004.
  const ticks = Array.from(
    { length: Math.round((top - bottom) / step) + 1 },
    (_, i) => Math.round((bottom + i * step) * 1e6) / 1e6,
  );
  const line = Math.round(15 * labelScale(fontScale));
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={StyleSheet.absoluteFill}
    >
      {ticks.map((tick) => (
        <View
          key={tick}
          style={[styles.tick, { top: plotY(range, tick) - line / 2, height: line }]}
        >
          <Text
            maxFontSizeMultiplier={LABEL_SCALE}
            numberOfLines={1}
            style={[styles.label, { width: axisWidth(fontScale) - 8, color: colors.secondary }]}
          >
            {axisLabel(tick, top)}
          </Text>
          <View style={[styles.rule, { backgroundColor: colors.border }]} />
        </View>
      ))}
    </View>
  );
}

// The mark under the finger, or the last one: what the plot has no room to say.
export function ChartReading({ mark }: { mark: ChartMark }) {
  const { colors } = useTheme();
  return (
    <Text style={[styles.reading, { color: colors.secondary }]}>
      <Text style={{ color: colors.text, fontWeight: "600" }}>{mark.text}</Text>
      {`  ${mark.label}`}
    </Text>
  );
}

const styles = StyleSheet.create({
  tick: { position: "absolute", left: 0, right: 0, flexDirection: "row", alignItems: "center" },
  label: { fontSize: 11, textAlign: "right", marginRight: 8, fontVariant: ["tabular-nums"] },
  rule: { flex: 1, height: 1 },
  reading: { fontSize: 17, paddingBottom: 16, fontVariant: ["tabular-nums"] },
});
