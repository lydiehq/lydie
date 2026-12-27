// The values of one row, as the screens' drivers have them (@lydie/contract/screens).
import type { DatabaseProperty, PropertyValue } from "@lydie/contract";
import * as screens from "@lydie/contract/screens";

import type { Core } from "./core-host";

export {
  allProperties,
  hasTime,
  headProperties,
  leadingCheck,
  optionChoices,
  pageRow,
  personChoices,
  personName,
  pickOption,
  relationChoices,
  relationParams,
  rowValues,
  toggled,
  typedValue,
  valueParts,
  withDay,
  withEnd,
  withTime,
} from "@lydie/contract/screens";
export type { Names, RowValue } from "@lydie/contract/screens";

export const setValue = (
  { runtime }: Pick<Core, "runtime">,
  property: Pick<DatabaseProperty, "id" | "databaseId">,
  rowId: string,
  value: PropertyValue,
) => screens.setValue(runtime, property, rowId, value);

export const pressButton = (
  { runtime }: Pick<Core, "runtime">,
  propertyId: string,
  rowId: string,
) => screens.pressButton(runtime, propertyId, rowId);

// What the probe writes at once, where a person picks in the sheet, which then closes.
export async function writeValue(
  core: Pick<Core, "store" | "runtime">,
  { page, property }: { page: string; property: string },
  value: PropertyValue,
): Promise<void> {
  const databaseId = (await core.store.getDoc(page))?.document.parentId;
  if (databaseId) await setValue(core, { id: property, databaseId }, page, value);
}
