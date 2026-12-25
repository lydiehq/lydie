import { axisRange } from "@lydie/contract/collection";
import { useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import {
  axisWidth,
  ChartAxis,
  ChartReading,
  LABEL_SCALE,
  labelScale,
  PLOT_HEIGHT,
  plotY,
} from "@/components/collection/ChartAxis";
import type { ChartMark } from "@/core/collection-chart";
import { useTheme } from "@/theme";

// Narrower than this and a column cannot be told from the next: then they scroll sideways.
const NARROWEST = 12;

export function ChartColumns({ marks, width }: { marks: readonly ChartMark[]; width: number }) {
  const { colors, marks: inks } = useTheme();
  const { fontScale } = useWindowDimensions();
  const [picked, setPicked] = useState(marks.length - 1);
  const range = axisRange(
    marks.map((mark) => mark.value),
    true,
  );
  const left = axisWidth(fontScale);
  const plot = width - left;
  const slot = Math.max(NARROWEST, plot / marks.length);
  const labelWidth = 60 * labelScale(fontScale);
  const every = Math.max(1, Math.ceil(labelWidth / slot));
  const onScreen = Math.floor(plot / slot);
  return (
    <View>
      <ChartReading mark={marks[picked] ?? marks.at(-1)!} />
      <View>
        <ChartAxis range={range} fontScale={fontScale} />
        <FlatList
          horizontal
          data={marks}
          extraData={picked}
          keyExtractor={(mark) => String(mark.key)}
          getItemLayout={(_, index) => ({ index, length: slot, offset: slot * index })}
          initialScrollIndex={Math.max(0, marks.length - onScreen)}
          initialNumToRender={onScreen + 1}
          showsHorizontalScrollIndicator={false}
          style={{ marginLeft: left, height: PLOT_HEIGHT + Math.round(24 * labelScale(fontScale)) }}
          renderItem={({ item, index }) => (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${item.label}: ${item.text}`}
              accessibilityState={{ selected: index === picked }}
              onPress={() => setPicked(index)}
              style={{ width: slot }}
            >
              <View style={styles.plot}>
                <View
                  style={{
                    width: Math.min(44, slot * 0.68),
                    height:
                      item.value > 0 ? Math.max(2, PLOT_HEIGHT - plotY(range, item.value)) : 0,
                    borderTopLeftRadius: 3,
                    borderTopRightRadius: 3,
                    backgroundColor: inks[item.color],
                    opacity: index === picked ? 1 : 0.7,
                  }}
                />
              </View>
              {index % every === 0 && (marks.length - index) * slot >= labelWidth * 0.7 ? (
                <Text
                  maxFontSizeMultiplier={LABEL_SCALE}
                  numberOfLines={1}
                  style={[styles.label, { width: labelWidth, color: colors.secondary }]}
                >
                  {item.label}
                </Text>
              ) : null}
            </Pressable>
          )}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  plot: { height: PLOT_HEIGHT, alignItems: "flex-start", justifyContent: "flex-end" },
  label: { position: "absolute", top: PLOT_HEIGHT + 6, left: 0, fontSize: 11 },
});
