import { StyleSheet, Text, View } from "react-native";

import { useTheme } from "@/theme";

type Props = {
  text: string;
  caption: string;
  goal: { text: string; share: number } | null;
};

export function ChartNumber({ text, caption, goal }: Props) {
  const { colors, marks } = useTheme();
  const progress = goal ? `${Math.round(goal.share * 100)}% of ${goal.text}` : null;
  return (
    <View
      accessible
      accessibilityLabel={[`${caption}: ${text}`, ...(progress ? [progress] : [])].join(", ")}
      style={styles.number}
    >
      <Text style={[styles.caption, { color: colors.secondary }]}>{caption}</Text>
      <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.figure, { color: colors.text }]}>
        {text}
      </Text>
      {goal ? (
        <>
          <View style={[styles.track, { backgroundColor: colors.border }]}>
            <View
              style={[styles.done, { width: `${goal.share * 100}%`, backgroundColor: marks.green }]}
            />
          </View>
          <Text style={[styles.caption, { color: colors.secondary }]}>{progress}</Text>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  number: { gap: 8 },
  figure: { fontSize: 64, fontWeight: "600", fontVariant: ["tabular-nums"] },
  caption: { fontSize: 15 },
  track: { height: 10, borderRadius: 5, overflow: "hidden" },
  done: { height: 10, borderRadius: 5 },
});
