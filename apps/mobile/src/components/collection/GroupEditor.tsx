import type { ViewOptionsAction, ViewOptionsPage } from "@lydie/contract/screens";

import { Arranged } from "@/components/collection/Arranged";
import { TYPE_SYMBOLS } from "@/components/collection/symbols";
import { PickHeading, PickRow } from "@/components/property/PickList";

type Props = {
  page: Extract<ViewOptionsPage, { kind: "grouping" }>;
  dispatch: (action: ViewOptionsAction) => void;
};

export function GroupEditor({ page, dispatch }: Props) {
  const { heading, nothing, properties, buckets, directions, hidesEmpty, groupsHeading, groups } =
    page;
  return (
    <>
      <PickHeading>{heading}</PickHeading>
      {nothing ? (
        <PickRow
          label={nothing.label}
          selected={nothing.selected}
          onPress={() => dispatch({ type: "groupBy" })}
        />
      ) : null}
      {properties.map(({ id, name, type, selected }) => (
        <PickRow
          key={id}
          label={name}
          icon={TYPE_SYMBOLS[type]}
          selected={selected}
          onPress={() => dispatch({ type: "groupBy", property: id })}
        />
      ))}
      {buckets.length > 0 ? <PickHeading>A group for each</PickHeading> : null}
      {buckets.map(({ id, label, selected }) => (
        <PickRow
          key={id}
          label={label}
          selected={selected}
          onPress={() => dispatch({ type: "pickBucket", bucket: id })}
        />
      ))}
      {directions.length > 0 ? <PickHeading>Order</PickHeading> : null}
      {directions.map(({ id, label, selected }) => (
        <PickRow
          key={id}
          label={label}
          selected={selected}
          onPress={() => dispatch({ type: "pickDirection", direction: id })}
        />
      ))}
      {hidesEmpty === null ? null : (
        <>
          <PickRow
            label="Hide empty groups"
            selected={hidesEmpty}
            onPress={() => dispatch({ type: "toggleEmpty" })}
          />
          <PickHeading>{groupsHeading}</PickHeading>
        </>
      )}
      <Arranged
        entries={groups}
        onShow={(group, shown) => dispatch({ type: "showGroup", group, shown })}
        onStep={(group, by) => dispatch({ type: "stepGroup", group, by })}
      />
    </>
  );
}
