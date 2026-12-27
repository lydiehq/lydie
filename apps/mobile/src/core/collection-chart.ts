// What a chart's drawing takes besides its figures.
import { compactNumber } from "@lydie/contract/collection";
import type { Heatmap } from "@lydie/contract/collection";
import type { ChartMark } from "@lydie/contract/screens";

export { createChartReader } from "@lydie/contract/screens";
export type { Chart, ChartMark, ChartReader } from "@lydie/contract/screens";

// A line's points where there are more than can be told apart: of each stretch its lowest and
// highest, so a peak is never left out.
export function thinned<T extends { value: number }>(points: readonly T[], most: number): T[] {
  if (points.length <= most) return [...points];
  const stretch = Math.ceil((points.length - 2) / Math.max(1, Math.floor((most - 2) / 2)));
  const kept = [points[0]!];
  for (let start = 1; start < points.length - 1; start += stretch) {
    const end = Math.min(points.length - 1, start + stretch);
    let low = start;
    let high = start;
    for (let i = start; i < end; i++) {
      if (points[i]!.value < points[low]!.value) low = i;
      if (points[i]!.value > points[high]!.value) high = i;
    }
    for (const i of new Set([Math.min(low, high), Math.max(low, high)])) kept.push(points[i]!);
  }
  return [...kept, points.at(-1)!];
}

// Which value each of a ring's `count` marks stands for; null all round when there is nothing.
export function ringTicks(values: readonly number[], count: number): (number | null)[] {
  const total = values.reduce((sum, value) => sum + value, 0);
  let index = 0;
  let end = values[0] ?? 0;
  return Array.from({ length: count }, (_, i) => {
    if (total <= 0) return null;
    const at = ((i + 0.5) / count) * total;
    while (at > end && index < values.length - 1) end += values[++index]!;
    return index;
  });
}

const SPOKEN = 12;

// A drawing in words. A long one is told by its ends and its extremes.
export function spokenMarks(marks: readonly ChartMark[]): string {
  const say = (mark: ChartMark) => `${mark.label}: ${mark.text}`;
  if (marks.length <= SPOKEN) return marks.map(say).join(", ");
  const by = (better: (a: number, b: number) => boolean) =>
    marks.reduce((best, mark) => (better(mark.value, best.value) ? mark : best));
  return [
    `${marks.length} points`,
    `first ${say(marks[0]!)}`,
    `lowest ${say(by((a, b) => a < b))}`,
    `highest ${say(by((a, b) => a > b))}`,
    `last ${say(marks.at(-1)!)}`,
  ].join(", ");
}

export function spokenHeatmap(map: Heatmap, unit: string): string {
  return [
    `${compactNumber(map.total)} ${unit}`,
    `days with any: ${map.activeDays}`,
    `current streak ${map.currentStreak}`,
    `longest streak ${map.longestStreak}`,
  ].join(", ");
}
