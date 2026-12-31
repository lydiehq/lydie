import type { DatabaseProperty, TableItem } from "@lydie/plugin-api/databases";
import { useGroupLabel } from "@lydie/plugin-api/databases";
import { Button, CollapseArrow } from "@lydie/plugin-api/ui";

import { useViewContext } from "./context.tsx";

type Props = {
  item: Extract<TableItem, { kind: "group" }>;
  property: DatabaseProperty | undefined;
  spansYears: boolean;
};

// A group's heading in the table and the list, which folds its pages away.
export function GroupToggle({ item, property, spansYears }: Props) {
  const { view, updateView } = useViewContext();
  const groupLabel = useGroupLabel();
  const groupBy = view.config.groupBy;
  const key = item.group.key;
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-expanded={!item.collapsed}
      onPress={() => {
        if (!groupBy) return;
        const collapsed = groupBy.collapsed ?? [];
        updateView(
          {
            groupBy: {
              ...groupBy,
              collapsed: item.collapsed ? collapsed.filter((k) => k !== key) : [...collapsed, key],
            },
          },
          { label: item.collapsed ? "Expand group" : "Collapse group" },
        );
      }}
      className="mb-1 ml-1.5 gap-2 px-1.5 text-sm text-gray-800"
    >
      <CollapseArrow
        aria-hidden
        className={`size-2.5 text-gray-500 transition-transform ${item.collapsed ? "" : "rotate-90"}`}
      />
      {groupLabel(key, property, item.group.label, spansYears)}
      <span className="text-xs font-normal text-gray-500">{item.group.count}</span>
    </Button>
  );
}
