/* oxlint-disable jsx-a11y/prefer-tag-over-role -- a group header is a row of the ARIA grid */
// Body items that are not pages: a group's header (collapsible) and a "+ New" row per group.
import type { DatabaseProperty, GroupKey, TableItem } from "@lydie/plugin-api/databases";
import { AddRegular, Button } from "@lydie/plugin-api/ui";

import { GroupToggle } from "../GroupToggle.tsx";
import { LEADING } from "./TableRow.tsx";

export function ExtraItem({
  item,
  ariaIndex,
  top,
  height,
  groupProperty,
  spansYears,
  onAdd,
}: {
  item: Exclude<TableItem, { kind: "row" }>;
  ariaIndex: number;
  top: number;
  height: number;
  groupProperty: DatabaseProperty | undefined;
  spansYears: boolean;
  onAdd: (group: GroupKey | undefined) => void;
}) {
  if (item.kind === "add") {
    return (
      <div
        className="absolute left-0 flex items-center"
        style={{ top, height, width: "var(--grid-w)" }}
      >
        <div aria-hidden className="shrink-0" style={{ width: "var(--inset)" }} />
        <div aria-hidden className="shrink-0" style={{ width: LEADING }} />
        <Button
          variant="ghost"
          size="sm"
          onPress={() => onAdd(item.group)}
          className="sticky font-normal text-gray-500"
          style={{ left: LEADING }}
        >
          <AddRegular aria-hidden data-icon="inline-start" />
          New
        </Button>
      </div>
    );
  }
  const key = item.group.key;
  return (
    <div
      role="row"
      aria-rowindex={ariaIndex}
      data-group={JSON.stringify(key)}
      className="absolute left-0 flex items-stretch bg-surface"
      style={{ top, height, width: "var(--grid-w)" }}
    >
      <div aria-hidden className="shrink-0" style={{ width: "var(--inset)" }} />
      <div className="flex grow items-end border-b border-gray-100">
        <div role="gridcell" aria-colindex={1} className="sticky left-0 z-[12] shrink-0">
          <GroupToggle item={item} property={groupProperty} spansYears={spansYears} />
        </div>
      </div>
    </div>
  );
}
