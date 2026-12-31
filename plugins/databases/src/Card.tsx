// A row as a card on the board: title and the view's visible properties.
import {
  ButtonValue,
  isEmptyValue,
  PropertyValueView,
  relatedRows,
  rowValue,
} from "@lydie/plugin-api/databases";
import type { Column, ViewRow } from "@lydie/plugin-api/databases";
import { memo } from "react";

import { FRESH_ROW, useFreshRow } from "./fresh-row.ts";

export const Card = memo(function Card({
  row,
  columns,
}: {
  row: ViewRow;
  columns: readonly Column[];
}) {
  const fresh = useFreshRow(row);
  return (
    <div
      data-fresh={fresh || undefined}
      className={`flex flex-col overflow-hidden rounded-[inherit] ${fresh ? FRESH_ROW : ""}`}
    >
      <div className="flex flex-col gap-1.5 p-2.5">
        <span className="text-sm leading-snug font-medium break-words text-gray-900">
          {row.title || <span className="text-gray-400">Untitled</span>}
        </span>
        {columns.slice(1).map((column) => {
          const value = rowValue(column.property, row);
          if (column.property.type === "button") {
            return (
              <div key={column.property.id} className="flex min-w-0">
                <ButtonValue property={column.property} rowId={row.id} />
              </div>
            );
          }
          if (isEmptyValue(value) && column.property.type !== "checkbox") return null;
          return (
            <div
              key={column.property.id}
              className="flex min-w-0 text-xs"
              title={column.property.name}
            >
              <PropertyValueView
                property={column.property}
                value={value}
                related={relatedRows(column.property, row)}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
});
