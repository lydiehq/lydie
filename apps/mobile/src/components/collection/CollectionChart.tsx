import type { CollectionChart as Chart } from "@lydie/contract/screens";
import { useEffect } from "react";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import type { BodyProps } from "@/components/collection/body-props";
import { PLOT_HEIGHT } from "@/components/collection/ChartAxis";
import { ChartBars } from "@/components/collection/ChartBars";
import { ChartColumns } from "@/components/collection/ChartColumns";
import { ChartDonut } from "@/components/collection/ChartDonut";
import { ChartHeatmap } from "@/components/collection/ChartHeatmap";
import { ChartLine } from "@/components/collection/ChartLine";
import { ChartNumber } from "@/components/collection/ChartNumber";
import { Waiting, WaitingBar } from "@/components/collection/Waiting";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { useTheme } from "@/theme";

const SIDE = 20;

export function CollectionChart({ body, viewId, head, onScrolled }: BodyProps<"chart">) {
  const { width } = useWindowDimensions();
  const { chart } = body;
  useEffect(() => {
    collectionProbeHooks()?.chart({ viewId, chart });
  }, [viewId, chart]);
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      contentContainerStyle={styles.content}
      scrollEventThrottle={16}
      onScroll={({ nativeEvent: { contentOffset, contentInset } }) =>
        onScrolled(contentOffset.y + contentInset.top)
      }
    >
      {head}
      <View style={styles.chart}>
        {body.message ? (
          <Note text={body.message} />
        ) : chart ? (
          <Drawing chart={chart} width={width - 2 * SIDE} />
        ) : (
          <Waiting>
            <WaitingBar width="100%" height={body.isNumber ? 80 : PLOT_HEIGHT} />
          </Waiting>
        )}
      </View>
    </ScrollView>
  );
}

function Drawing({ chart, width }: { chart: Chart; width: number }) {
  switch (chart.kind) {
    case "hint":
      return <Note text={chart.text} />;
    case "number":
      return <ChartNumber {...chart} />;
    case "bars":
      return <ChartBars marks={chart.marks} />;
    case "columns":
      // Other dates start at their own end, not where the ones before were scrolled to.
      return <ChartColumns key={chart.marks.length} marks={chart.marks} width={width} />;
    case "line":
      return (
        <ChartLine
          marks={chart.marks}
          color={chart.color}
          fromZero={chart.fromZero}
          width={width}
        />
      );
    case "donut":
      return <ChartDonut marks={chart.marks} total={chart.total} />;
    case "heatmap":
      return (
        <ChartHeatmap
          values={new Map(chart.days.map(({ id, value }) => [id, value]))}
          today={chart.today}
          weeks={chart.weeks}
          color={chart.color}
          unit={chart.unit}
          width={width}
        />
      );
  }
}

function Note({ text }: { text: string }) {
  const { colors } = useTheme();
  return <Text style={[styles.note, { color: colors.secondary }]}>{text}</Text>;
}

const styles = StyleSheet.create({
  content: { paddingBottom: 96 },
  chart: { paddingHorizontal: SIDE, paddingTop: 12 },
  note: { fontSize: 15, textAlign: "center", marginTop: 36 },
});
