import { gridDays, monthLabel, shiftAnchor } from "@lydie/contract/collection";
import { SymbolView } from "expo-symbols";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useTheme } from "@/theme";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// The days' cells do not grow with the text.
const MOST_SCALE = 1.4;

type Props = {
  // The days picked, first and last (the same for one day); null for none.
  from: string | null;
  to: string | null;
  today: string;
  onPick: (day: string) => void;
};

export function MonthGrid({ from, to, today, onPick }: Props) {
  const { colors } = useTheme();
  const [anchor, setAnchor] = useState(from ?? today);
  const month = anchor.slice(0, 7);
  const step = (by: number, label: string) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={8}
      onPress={() => setAnchor(shiftAnchor(anchor, "month", by))}
      style={styles.step}
    >
      <SymbolView
        name={
          by < 0
            ? { ios: "chevron.left", android: "chevron_left" }
            : { ios: "chevron.right", android: "chevron_right" }
        }
        size={16}
        weight="semibold"
        tintColor={colors.text}
      />
    </Pressable>
  );
  return (
    <View style={styles.month}>
      <View style={styles.bar}>
        <Text style={[styles.name, { color: colors.text }]}>{monthLabel(anchor)}</Text>
        {step(-1, "Previous month")}
        {step(1, "Next month")}
      </View>
      <View style={styles.grid}>
        {WEEKDAYS.map((day) => (
          <Text
            key={day}
            maxFontSizeMultiplier={MOST_SCALE}
            style={[styles.weekday, { color: colors.secondary }]}
          >
            {day}
          </Text>
        ))}
        {gridDays(anchor, "month").map((day) => {
          const end = day === from || day === to;
          const within = from !== null && to !== null && day > from && day < to;
          return (
            <Pressable
              key={day}
              accessibilityRole="button"
              accessibilityLabel={`${Number(day.slice(8))} ${monthLabel(day)}`}
              accessibilityState={{ selected: end || within }}
              onPress={() => onPick(day)}
              style={styles.cell}
            >
              <View
                style={[
                  styles.day,
                  within && { backgroundColor: colors.pressed },
                  end && { backgroundColor: colors.text },
                ]}
              >
                <Text
                  maxFontSizeMultiplier={MOST_SCALE}
                  style={[
                    styles.number,
                    {
                      color: end
                        ? colors.surface
                        : day.startsWith(month)
                          ? colors.text
                          : colors.tertiary,
                    },
                    day === today && styles.today,
                  ]}
                >
                  {Number(day.slice(8))}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  month: { paddingHorizontal: 12 },
  bar: { flexDirection: "row", alignItems: "center", paddingHorizontal: 8, paddingBottom: 8 },
  name: { flex: 1, fontSize: 17, fontWeight: "600" },
  step: { width: 44, height: 36, alignItems: "center", justifyContent: "center" },
  grid: { flexDirection: "row", flexWrap: "wrap" },
  weekday: { width: `${100 / 7}%`, textAlign: "center", fontSize: 12, paddingBottom: 4 },
  cell: { width: `${100 / 7}%`, height: 44, alignItems: "center", justifyContent: "center" },
  day: { width: 38, height: 38, borderRadius: 19, alignItems: "center", justifyContent: "center" },
  number: { fontSize: 17 },
  today: { fontWeight: "700", textDecorationLine: "underline" },
});
