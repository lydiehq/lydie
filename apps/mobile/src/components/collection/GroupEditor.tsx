import type {
  DatabaseDefinition,
  DatabaseView,
  DateBucket,
  GroupBy,
  GroupKey,
} from "@lydie/contract";
import {
  canGroupBy,
  groupEntries,
  groupLabel,
  isDateGrouping,
  moveGroup,
  showGroup,
  withOrder,
} from "@lydie/contract/collection";

import { ArrangeRow } from "@/components/collection/ArrangeRow";
import { TYPE_SYMBOLS } from "@/components/collection/symbols";
import { PickHeading, PickRow } from "@/components/property/PickList";
import { listParams } from "@/core/collection";
import { useAsking, useViewWindow } from "@/core/collection-hooks";

const BUCKETS: readonly { bucket: DateBucket; label: string }[] = [
  { bucket: "day", label: "Day" },
  { bucket: "week", label: "Week" },
  { bucket: "month", label: "Month" },
  { bucket: "year", label: "Year" },
];

type Props = {
  definition: DatabaseDefinition;
  view: DatabaseView;
  onChange: (groupBy: GroupBy | null) => void;
};

export function GroupEditor({ definition, view, onChange }: Props) {
  const { groupBy } = view.config;
  const property = definition.properties.find((p) => p.id === groupBy?.propertyId);
  const asking = useAsking();
  // Every group there would be without an order of one's own, empty ones too.
  const every = useViewWindow(
    groupBy
      ? {
          ...listParams(
            definition,
            {
              ...view,
              config: {
                ...view.config,
                groupBy: { ...withOrder(groupBy, null), hideEmpty: false },
              },
            },
            asking,
          ),
          window: { offset: 0, limit: 0 },
        }
      : null,
  );
  const automatic = every.groups.map((group) => group.key);
  const entries = groupBy && !every.isLoading ? groupEntries(groupBy, automatic) : [];
  const shown = entries.filter((entry) => entry.shown).map((entry) => entry.key);
  const arrange = (order: GroupKey[]) => groupBy && onChange(withOrder(groupBy, order));

  return (
    <>
      <PickHeading>{view.type === "board" ? "Columns by" : "Group by"}</PickHeading>
      {view.type === "board" ? null : (
        <PickRow label="Nothing" selected={!property} onPress={() => onChange(null)} />
      )}
      {definition.properties.filter(canGroupBy).map(({ id, name, type }) => (
        <PickRow
          key={id}
          label={name}
          icon={TYPE_SYMBOLS[type]}
          selected={id === property?.id}
          onPress={() => {
            if (id !== property?.id) onChange({ propertyId: id, direction: "asc" });
          }}
        />
      ))}
      {groupBy && isDateGrouping(property) ? (
        <>
          <PickHeading>A group for each</PickHeading>
          {BUCKETS.map(({ bucket, label }) => (
            <PickRow
              key={bucket}
              label={label}
              selected={(groupBy.dateBucket ?? "month") === bucket}
              // Another bucket has other groups: an order of the old ones would hide them all.
              onPress={() => onChange({ ...withOrder(groupBy, null), dateBucket: bucket })}
            />
          ))}
        </>
      ) : null}
      {groupBy && property ? (
        <>
          <PickHeading>Order</PickHeading>
          {(["asc", "desc"] as const).map((direction) => (
            <PickRow
              key={direction}
              label={direction === "asc" ? "Ascending" : "Descending"}
              selected={!groupBy.order && groupBy.direction === direction}
              onPress={() => onChange({ ...withOrder(groupBy, null), direction })}
            />
          ))}
          <PickRow
            label="Hide empty groups"
            selected={groupBy.hideEmpty ?? false}
            onPress={() => onChange({ ...groupBy, hideEmpty: !groupBy.hideEmpty })}
          />
          <PickHeading>{view.type === "board" ? "Columns" : "Groups"}</PickHeading>
          {entries.map(({ key, shown: on }, i) => {
            const above = shown[i - 1];
            const below = shown[i + 1];
            return (
              <ArrangeRow
                key={JSON.stringify(key)}
                label={groupLabel(key, property)}
                shown={on}
                // A view without groups would show nothing at all.
                onShow={
                  on && shown.length === 1 ? undefined : (to) => arrange(showGroup(shown, key, to))
                }
                onUp={
                  on && above !== undefined
                    ? () => arrange(moveGroup(shown, key, above, "before"))
                    : undefined
                }
                onDown={
                  on && below !== undefined
                    ? () => arrange(moveGroup(shown, key, below, "after"))
                    : undefined
                }
              />
            );
          })}
        </>
      ) : null}
    </>
  );
}
