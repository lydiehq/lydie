import { chartQuery } from "../../collection/index.ts";
import { failure } from "./body.ts";
import type { Body, BodyPorts, Shown } from "./body.ts";
import { createChartReader } from "./chart.ts";
import type { Chart } from "./chart.ts";
import type { CollectionChart } from "./contract.ts";
import { listParams } from "./query.ts";

function chartOf(chart: Chart): CollectionChart {
  if (chart.kind !== "heatmap") return chart;
  const { values, ...rest } = chart;
  return { ...rest, days: [...values].map(([id, value]) => ({ id, value })) };
}

export function chartBody({ views, changed }: BodyPorts, first: Shown): Body {
  const reader = createChartReader(views);
  let isNumber = false;
  const body: Body = {
    show({ definition, view, asking, search }) {
      const settings = view.config.layout.chart;
      isNumber = settings?.kind === "number";
      const params = listParams(definition, view, asking, search);
      reader.ask({
        query: chartQuery(definition, view, params, asking.today),
        settings,
        today: asking.today,
      });
    },
    state() {
      const { chart, error } = reader.getSnapshot();
      return {
        kind: "chart",
        phase: error ? "failed" : chart ? "ready" : "loading",
        message: error ? failure(error) : null,
        chart: error || !chart ? null : chartOf(chart),
        isNumber,
      };
    },
    act() {},
    connect: () => reader.subscribe(changed),
  };
  body.show(first);
  return body;
}
