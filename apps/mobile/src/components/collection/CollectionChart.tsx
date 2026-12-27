import type { DatabaseDefinition, DatabaseView } from "@lydie/contract";
import { useEffect } from "react";
import type { ReactNode } from "react";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { PLOT_HEIGHT } from "@/components/collection/ChartAxis";
import { ChartBars } from "@/components/collection/ChartBars";
import { ChartColumns } from "@/components/collection/ChartColumns";
import { ChartDonut } from "@/components/collection/ChartDonut";
import { ChartHeatmap } from "@/components/collection/ChartHeatmap";
import { ChartLine } from "@/components/collection/ChartLine";
import { ChartNumber } from "@/components/collection/ChartNumber";
import { Waiting, WaitingBar } from "@/components/collection/Waiting";
import type { Chart } from "@/core/collection-chart";
import { useChart } from "@/core/collection-hooks";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { useTheme } from "@/theme";

const SIDE = 20;

type Props = {
  definition: DatabaseDefinition;
  view: DatabaseView;
  head: ReactNode;
  search: string;
  onScrolled: (offset: number) => void;
};

export function CollectionChart({ definition, view, head, search, onScrolled }: Props) {
  const { width } = useWindowDimensions();
  const { chart, error } = useChart(definition, view, search);
  useEffect(() => {
    collectionProbeHooks()?.chart({ viewId: view.id, chart });
  }, [view.id, chart]);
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
        {error ? (
          <Note text={`This view could not be read. ${error.message}`} />
        ) : chart ? (
          <Drawing chart={chart} width={width - 2 * SIDE} />
        ) : (
          <Waiting>
            <WaitingBar
              width="100%"
              height={view.config.layout.chart?.kind === "number" ? 80 : PLOT_HEIGHT}
            />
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
          values={chart.values}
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
