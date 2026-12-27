// The trash, as its screen's driver has it (@lydie/contract/screens), over what is open here.
import type { TrashItem } from "@lydie/contract";
import * as screens from "@lydie/contract/screens";
import type { Trashed } from "@lydie/contract/screens";

import type { Core } from "./core-host";
import { pageReads } from "./page-reads";

export const listTrash = ({
  store,
  runtime,
  workspaceId,
  hosted,
}: Pick<Core, "store" | "runtime" | "workspaceId" | "hosted">): Promise<Trashed[]> =>
  screens.listTrash({
    writer: runtime,
    reads: pageReads(store, workspaceId),
    workspaceId,
    hosted: hosted !== null,
  });

type Entry = Pick<TrashItem, "kind" | "id">;

export const restoreItem = ({ runtime }: Pick<Core, "runtime">, entry: Entry) =>
  screens.restoreItem({ writer: runtime }, entry);

export const deleteForever = ({ runtime }: Pick<Core, "runtime">, entry: Entry) =>
  screens.deleteForever({ writer: runtime }, entry);

export const emptyTrash = ({ runtime, workspaceId }: Pick<Core, "runtime" | "workspaceId">) =>
  screens.emptyTrash({ writer: runtime, workspaceId });

export const asksBeforeTrash = (
  { store, workspaceId }: Pick<Core, "store" | "workspaceId">,
  id: string,
) => screens.asksBeforeTrash({ reads: pageReads(store, workspaceId) }, id);
