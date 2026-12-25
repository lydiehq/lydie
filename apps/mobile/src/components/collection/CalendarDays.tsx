import type { ViewRow } from "@lydie/contract";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { dayName } from "@/core/collection-calendar";
import { useTheme } from "@/theme";

// Seven columns have no room for the largest text sizes.
const MOST_SCALE = 1.4;
const NUMBER = 32;
const DOTS = 3;

const numberSize = (fontScale: number) => Math.round(NUMBER * Math.min(fontScale, MOST_SCALE));

export const weekHeight = (fontScale: number) => numberSize(fontScale) + 16;

type Props = {
  days: readonly string[];
  perWeek: number;
  // Days outside it are faded; null for a week, where every day counts.
  month: string | null;
  today: string;
  selected: string | null;
  byDay: ReadonlyMap<string, readonly ViewRow[]>;
  onPick: (day: string) => void;
};

export function CalendarDays({ days, perWeek, month, today, selected, byDay, onPick }: Props) {
  const { colors, marks } = useTheme();
  const { fontScale } = useWindowDimensions();
  const size = numberSize(fontScale);
  return (
    <View style={styles.grid}>
      {days.map((day) => {
        const count = byDay.get(day)?.length ?? 0;
        const isSelected = day === selected;
        const isToday = day === today;
        const outside = month !== null && !day.startsWith(month);
        const ink = isSelected
          ? colors.surface
          : isToday
            ? marks.red
            : outside
              ? colors.tertiary
              : colors.text;
        return (
          <Pressable
            key={day}
            accessibilityRole="button"
            accessibilityLabel={[
              dayName(day),
              ...(isToday ? ["today"] : []),
              count === 1 ? "1 page" : `${count} pages`,
            ].join(", ")}
            accessibilityState={{ selected: isSelected }}
            onPress={() => onPick(day)}
            style={[styles.cell, { width: `${100 / perWeek}%`, height: weekHeight(fontScale) }]}
          >
            <View
              style={[
                styles.circle,
                { width: size, height: size, borderRadius: size / 2 },
                isSelected && { backgroundColor: isToday ? marks.red : colors.text },
              ]}
            >
              <Text
                maxFontSizeMultiplier={MOST_SCALE}
                style={[styles.number, { color: ink }, isToday && styles.today]}
              >
                {Number(day.slice(8))}
              </Text>
            </View>
            <View style={[styles.dots, outside && styles.faded]}>
              {Array.from({ length: Math.min(DOTS, count) }, (_, i) => (
                <View key={i} style={[styles.dot, { backgroundColor: marks.blue }]} />
              ))}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap" },
  cell: { alignItems: "center" },
  circle: { alignItems: "center", justifyContent: "center" },
  number: { fontSize: 17 },
  today: { fontWeight: "700" },
  dots: { flexDirection: "row", gap: 3, height: 6, marginTop: 3 },
  dot: { width: 5, height: 5, borderRadius: 3 },
  faded: { opacity: 0.4 },
});
