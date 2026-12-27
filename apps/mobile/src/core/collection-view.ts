import type { DatabaseView } from "@lydie/contract";
import * as screens from "@lydie/contract/screens";

import type { Core } from "./core-host";

export { createViewChoices, rememberedView, shownView, viewChoices } from "@lydie/contract/screens";
export type { Personal } from "@lydie/contract/screens";

export const saveForEveryone = (
  { runtime }: Pick<Core, "runtime">,
  saved: DatabaseView,
  shown: DatabaseView,
) => screens.saveForEveryone(runtime, saved, shown);
