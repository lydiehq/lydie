import type { Color } from "@lydie/contract";
import { compactNumber, heatmap } from "@lydie/contract/collection";
import { useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { GestureResponderEvent } from "react-native";

import { LABEL_SCALE, labelScale } from "@/components/collection/ChartAxis";
import { dayName } from "@/core/collection-calendar";
import { spokenHeatmap } from "@/core/collection-chart";
import { useTheme } from "@/theme";

const CELL = 14;
const PITCH = CELL + 3;
const FEWEST_WEEKS = 4;
const LEVELS = [0, 0.3, 0.55, 0.8, 1];
const DAY_LABELS = ["Mon", null, "Wed", null, "Fri", null, null];

type Props = {
  values: ReadonlyMap<string, number>;
  today: string;
  weeks: number;
  color: Color;
  unit: string;
  width: number;
};

// A column per week, as many as fit, and the last one is this week.
export function ChartHeatmap({ values, today, weeks, color, unit, width }: Props) {
  const { colors, marks } = useTheme();
  const { fontScale } = useWindowDimensions();
  const [picked, setPicked] = useState<string | null>(null);
  const left = Math.round(30 * labelScale(fontScale));
  const fit = Math.max(FEWEST_WEEKS, Math.floor((width - left) / PITCH));
  const map = heatmap(values, today, Math.min(weeks, fit));
  const follow = ({ nativeEvent: { locationX, locationY } }: GestureResponderEvent) => {
    const cell = map.weeks[Math.floor(locationX / PITCH)]?.[Math.floor(locationY / PITCH)];
    if (cell && !cell.future) setPicked(cell.day);
  };
  const text = { color: colors.secondary };
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={`Heatmap, ${spokenHeatmap(map, unit)}`}
      style={styles.heatmap}
    >
      <View>
        <View style={{ height: Math.round(18 * labelScale(fontScale)), marginLeft: left }}>
          {map.months.map(({ column, label }) => (
            <Text
              key={column}
              maxFontSizeMultiplier={LABEL_SCALE}
              style={[styles.month, text, { left: column * PITCH }]}
            >
              {label}
            </Text>
          ))}
        </View>
        <View style={styles.row}>
          <View style={{ width: left }}>
            {DAY_LABELS.map((label, i) => (
              <View key={i} style={styles.dayLabel}>
                <Text
                  maxFontSizeMultiplier={LABEL_SCALE}
                  numberOfLines={1}
                  style={[styles.small, text]}
                >
                  {label}
                </Text>
              </View>
            ))}
          </View>
          <View
            onStartShouldSetResponder={() => true}
            onResponderGrant={follow}
            onResponderMove={follow}
          >
            <View pointerEvents="none" style={styles.row}>
              {map.weeks.map((week) => (
                <View key={week[0]!.day} style={styles.week}>
                  {week.map(({ day, level, future }) => (
                    <View
                      key={day}
                      style={[
                        styles.cell,
                        { backgroundColor: colors.border },
                        future && styles.future,
                        day === (picked ?? today) && { borderWidth: 1.5, borderColor: colors.text },
                      ]}
                    >
                      {level > 0 ? (
                        <View
                          style={{
                            flex: 1,
                            opacity: LEVELS[level],
                            backgroundColor: marks[color],
                          }}
                        />
                      ) : null}
                    </View>
                  ))}
                </View>
              ))}
            </View>
          </View>
        </View>
      </View>
      <Text style={[styles.said, { color: colors.text }]}>
        {`${dayName(picked ?? today)}: ${compactNumber(values.get(picked ?? today) ?? 0)} ${unit}`}
      </Text>
      <View style={styles.stats}>
        <Text style={[styles.stat, text]}>{`Streak ${map.currentStreak}`}</Text>
        <Text style={[styles.stat, text]}>{`Longest ${map.longestStreak}`}</Text>
        <Text style={[styles.stat, text]}>{`Days ${map.activeDays}`}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  heatmap: { gap: 12 },
  row: { flexDirection: "row" },
  month: { position: "absolute", top: 0, fontSize: 11 },
  dayLabel: { height: PITCH, justifyContent: "center" },
  small: { fontSize: 10 },
  week: { width: PITCH },
  cell: { width: CELL, height: CELL, borderRadius: 3, marginBottom: 3, overflow: "hidden" },
  future: { opacity: 0.35 },
  said: { fontSize: 15 },
  stats: { flexDirection: "row", flexWrap: "wrap", columnGap: 16, rowGap: 4 },
  stat: { fontSize: 13, fontVariant: ["tabular-nums"] },
});
