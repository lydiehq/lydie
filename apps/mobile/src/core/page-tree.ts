// The page tree of @lydie/contract/screens over a store here.
import * as screens from "@lydie/contract/screens";
import type { PageTree, PageTreeOptions } from "@lydie/contract/screens";
import type { Store } from "@lydie/store";

import { pageReads } from "./page-reads";

export { LEVEL_FIRST } from "@lydie/contract/screens";
export type { PageTree, TreeItem, TreeRow } from "@lydie/contract/screens";

export const createPageTree = (
  store: Pick<Store, "live">,
  workspaceId: string,
  options?: PageTreeOptions,
): PageTree => screens.createPageTree(pageReads(store, workspaceId), options);
