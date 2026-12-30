import * as screens from "@lydie/contract/screens";
import type { Personal } from "@lydie/contract/screens";

import type { Core } from "./core-host.ts";

export {
  createViewChoices,
  rememberedView,
  saveForEveryone,
  shownView,
  viewChoices,
} from "@lydie/contract/screens";
export type { Personal } from "@lydie/contract/screens";

// What the probe changes in a view at once, where a person goes through the sheet.
export function changeView(
  { store, live }: Pick<Core, "store" | "live">,
  { collection, view }: { collection: string; view: string },
  patch: Personal | null,
) {
  const saved = live
    .definition(collection)
    .getSnapshot()
    .data[0]?.views.find((each) => each.id === view);
  if (saved) screens.viewChoices(store).change(saved, patch);
}
