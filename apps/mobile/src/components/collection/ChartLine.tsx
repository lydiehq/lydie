import type { Color } from "@lydie/contract";
import { axisRange } from "@lydie/contract/collection";
import { useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { GestureResponderEvent } from "react-native";

import {
  axisWidth,
  ChartAxis,
  ChartReading,
  LABEL_SCALE,
  labelScale,
  PLOT_HEIGHT,
  plotY,
} from "@/components/collection/ChartAxis";
import { spokenMarks, thinned } from "@/core/collection-chart";
import type { ChartMark } from "@/core/collection-chart";
import { useTheme } from "@/theme";

const STROKE = 2.5;
const DOT = 10;

type Props = {
  marks: readonly ChartMark[];
  color: Color;
  fromZero: boolean;
  width: number;
};

export function ChartLine({ marks, color, fromZero, width }: Props) {
  const { colors, marks: inks } = useTheme();
  const { fontScale } = useWindowDimensions();
  const [picked, setPicked] = useState<number | null>(null);
  const range = axisRange(
    marks.map((mark) => mark.value),
    fromZero,
  );
  const left = axisWidth(fontScale);
  const plot = width - left - DOT;
  const last = marks.length - 1;
  const x = (index: number) => DOT / 2 + (last === 0 ? plot / 2 : (index / last) * plot);
  const points = marks.map((mark, i) => ({
    x: x(i),
    y: plotY(range, mark.value),
    value: mark.value,
  }));
  // Closer than two points of screen apart, a line's points are one stroke.
  const drawn = thinned(points, Math.floor(plot / 2));
  const shown = Math.min(picked ?? last, last);
  const at = points[shown]!;
  const labelWidth = 60 * labelScale(fontScale);
  const every = Math.max(1, Math.ceil(marks.length / Math.floor(plot / labelWidth)));
  const follow = ({ nativeEvent }: GestureResponderEvent) =>
    setPicked(
      Math.max(0, Math.min(last, Math.round(((nativeEvent.locationX - DOT / 2) / plot) * last))),
    );
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={`Line, ${spokenMarks(marks)}`}>
      <ChartReading mark={marks[shown]!} />
      <View style={{ height: PLOT_HEIGHT + Math.round(24 * labelScale(fontScale)) }}>
        <ChartAxis range={range} fontScale={fontScale} />
        <View
          onStartShouldSetResponder={() => true}
          onResponderGrant={follow}
          onResponderMove={follow}
          style={[styles.plot, { left }]}
        >
          <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            {drawn.slice(1).map((to, i) => {
              const from = drawn[i]!;
              const length = Math.hypot(to.x - from.x, to.y - from.y) + STROKE;
              return (
                <View
                  key={i}
                  style={{
                    position: "absolute",
                    left: (from.x + to.x - length) / 2,
                    top: (from.y + to.y - STROKE) / 2,
                    width: length,
                    height: STROKE,
                    borderRadius: STROKE / 2,
                    backgroundColor: inks[color],
                    transform: [{ rotate: `${Math.atan2(to.y - from.y, to.x - from.x)}rad` }],
                  }}
                />
              );
            })}
            <View
              style={[
                styles.dot,
                {
                  left: at.x - DOT / 2,
                  top: at.y - DOT / 2,
                  backgroundColor: inks[color],
                  borderColor: colors.surface,
                },
              ]}
            />
            {marks.map((mark, i) =>
              i % every === 0 && (last === 0 || plot - x(i) >= labelWidth * 0.7) ? (
                <Text
                  key={i}
                  maxFontSizeMultiplier={LABEL_SCALE}
                  numberOfLines={1}
                  style={[
                    styles.label,
                    { left: x(i) - DOT / 2, width: labelWidth, color: colors.secondary },
                  ]}
                >
                  {mark.label}
                </Text>
              ) : null,
            )}
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  plot: { position: "absolute", top: 0, right: 0, bottom: 0 },
  dot: { position: "absolute", width: DOT, height: DOT, borderRadius: DOT / 2, borderWidth: 2 },
  label: { position: "absolute", top: PLOT_HEIGHT + 6, fontSize: 11 },
});
