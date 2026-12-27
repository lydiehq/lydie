import type { DatabaseDefinition, DatabaseView } from "@lydie/contract";
import { allColumns, movedColumns, withColumn } from "@lydie/contract/collection";

import { ArrangeRow } from "@/components/collection/ArrangeRow";
import { TYPE_SYMBOLS } from "@/components/collection/symbols";
import type { Personal } from "@/core/collection-view";

type Props = {
  definition: DatabaseDefinition;
  view: DatabaseView;
  onChange: (patch: Personal) => void;
};

// Which properties a view shows, in its order. The title is always there, and first.
export function ColumnsEditor({ definition, view, onChange }: Props) {
  const columns = allColumns(definition, view);
  return columns.map(({ property: { id, name, type }, visible }, i) => {
    const before = columns[i - 1];
    const fixed = type === "title";
    const place = (beforeId: string | null) =>
      onChange({ columns: movedColumns(columns, id, beforeId) });
    return (
      <ArrangeRow
        key={id}
        label={name}
        icon={TYPE_SYMBOLS[type]}
        shown={visible}
        onShow={
          fixed
            ? undefined
            : (on) => onChange({ columns: withColumn(columns, id, { visible: on }) })
        }
        onUp={
          fixed || !before || before.property.type === "title"
            ? undefined
            : () => place(before.property.id)
        }
        onDown={
          fixed || i === columns.length - 1
            ? undefined
            : () => place(columns[i + 2]?.property.id ?? null)
        }
      />
    );
  });
}
