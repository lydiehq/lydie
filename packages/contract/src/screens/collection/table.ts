import { buttonLabel, visibleColumns } from "../../collection/index.ts";
import { isStoredType } from "../../database/index.ts";
import type { DatabaseDefinition, DatabaseProperty, DatabaseView } from "../../database/index.ts";
import { createKeys } from "../keys.ts";
import type { Keys } from "../keys.ts";
import type { BodyOf } from "./contract.ts";

export type CellPress = "toggle" | "edit" | "run" | "open";

// What a tap on a cell does. One that cannot be edited here opens its page.
export function cellPress({ type }: DatabaseProperty, readOnly: boolean): CellPress {
  if (readOnly) return "open";
  if (type === "button") return "run";
  if (type === "checkbox") return "toggle";
  return isStoredType(type) && type !== "files" && type !== "uniqueId" ? "edit" : "open";
}

export function tableColumns(
  definition: DatabaseDefinition,
  view: DatabaseView,
  canEdit: boolean,
  keys: Keys = createKeys(),
): Pick<BodyOf<"table">, "titleName" | "titleWidth" | "columns"> {
  const { columns, sorts } = view.config;
  const [title, ...beside] = visibleColumns(definition, view);
  return {
    titleName: title?.property.name ?? "Name",
    titleWidth: title?.width ?? 0,
    columns: beside.map(({ property }) => ({
      id: property.id,
      key: keys(property.id),
      name: property.name,
      type: property.type,
      width: columns.find((c) => c.propertyId === property.id)?.width ?? null,
      sorted: sorts.find((s) => s.propertyId === property.id)?.direction ?? null,
      press: cellPress(property, !canEdit),
      button: property.type === "button" ? buttonLabel(property) : null,
      enabled: canEdit && Boolean(property.config.button?.actions.length),
    })),
  };
}
