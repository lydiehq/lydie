// Each view type as a drawing, for menus that show rather than name it ("New view", the starters).
import type { ViewType } from "@lydie/plugin-api/databases";
import {
  BoardViewIllustration,
  CalendarViewIllustration,
  ChartViewIllustration,
  ListViewIllustration,
  TableViewIllustration,
} from "@lydie/plugin-api/ui";
import type { IllustrationProps } from "@lydie/plugin-api/ui";
import type { ReactNode } from "react";

export const VIEW_DRAWINGS: Record<ViewType, (props: IllustrationProps) => ReactNode> = {
  table: TableViewIllustration,
  board: BoardViewIllustration,
  list: ListViewIllustration,
  calendar: CalendarViewIllustration,
  chart: ChartViewIllustration,
};
